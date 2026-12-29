'use strict';
process.env.TZ = process.env.TZ || 'Europe/Paris';

const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const config = require('./config');
require('./db');
const auth = require('./auth');
const api = require('./api');
const { startScheduler } = require('./push');
const { startCalendarSync } = require('./google-calendar');
const { startHealthScheduler } = require('./health');
const { startCareScheduler } = require('./care');
const activity = require('./activity');
const { startBudgetSync } = require('./budget');

const PUBLIC = path.join(__dirname, '..', 'public');
const app = express();

app.set('trust proxy', 'loopback, linklocal, uniquelocal'); // derrière Caddy
app.disable('x-powered-by');
app.use(cookieParser());

app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use(auth.router);
// réception automatique des pas (jeton personnel dans l'adresse, sans session)
app.use('/hook', activity.hook);
app.use('/api', api);

// Pages
const page = (file) => (req, res) => res.set('Cache-Control', 'no-cache').sendFile(path.join(PUBLIC, file));

app.get('/login', (req, res, next) => (auth.sessionUser(req) ? res.redirect('/') : next()), page('login.html'));
// ancienne adresse de l'appli Sick
app.get(['/sante', '/sick'], (req, res) => res.redirect('/#/sante'));
app.get('/', (req, res, next) => (auth.sessionUser(req) ? next() : res.redirect('/login')), page('admin/index.html'));
app.get(['/display', '/ecran'], (req, res) =>
  page(auth.isDisplayAuthed(req) ? 'display/index.html' : 'display/login.html')(req, res));

// Fichiers statiques
app.get('/sw.js', (req, res) => res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/' }).sendFile(path.join(PUBLIC, 'sw.js')));
app.use('/vendor/sortable.min.js', (req, res) => res.sendFile(require.resolve('sortablejs/Sortable.min.js')));
// lecteur de codes-barres (téléphones sans détection native, ex. iPhone)
const zxing = path.join(path.dirname(require.resolve('zxing-wasm/reader')), '..', '..');
app.get('/vendor/zxing/reader.js', (req, res) => res.sendFile(path.join(zxing, 'iife', 'reader', 'index.js')));
app.get('/vendor/zxing/zxing_reader.wasm', (req, res) => res.sendFile(path.join(zxing, 'reader', 'zxing_reader.wasm')));
// « no-cache » = revalidation à chaque ouverture (304 si inchangé) : jamais un nouvel écran avec un ancien app.js
app.use(express.static(PUBLIC, { index: false, setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

app.use((req, res) => res.status(404).send('Page introuvable'));

app.listen(config.port, () => {
  console.log(`🏡 Organisation familiale sur le port ${config.port} — ${config.publicUrl}`);
  if (!config.googleClientId) console.warn('[config] GOOGLE_CLIENT_ID absent : connexion Google désactivée');
  startScheduler();
  startCalendarSync();
  startHealthScheduler();
  startCareScheduler();
  activity.startActivityScheduler();
  startBudgetSync();
});
