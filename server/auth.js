'use strict';
const crypto = require('crypto');
const express = require('express');
const { OAuth2Client } = require('google-auth-library');
const { db } = require('./db');
const config = require('./config');

const SESSION_DAYS = 90;
const SESSION_COOKIE = 'fam_session';
const DISPLAY_COOKIE = 'fam_display';

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.readonly';
const BASE_SCOPES = ['openid', 'email', 'profile'];

function oauthClient() {
  return new OAuth2Client(config.googleClientId, config.googleClientSecret, `${config.publicUrl}/auth/google/callback`);
}

function cookieOpts(maxAgeMs) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.publicUrl.startsWith('https://'),
    maxAge: maxAgeMs,
    path: '/',
  };
}

// ---------- sessions admin ----------
function createSession(res, email) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 86400000;
  db.prepare('INSERT INTO sessions(token, email, expires_at) VALUES (?,?,?)').run(token, email, expires);
  res.cookie(SESSION_COOKIE, token, cookieOpts(SESSION_DAYS * 86400000));
}

function sessionUser(req) {
  const token = req.cookies && req.cookies[SESSION_COOKIE];
  if (!token) return null;
  const row = db.prepare(`SELECT u.* FROM sessions s JOIN users u ON u.email = s.email
                          WHERE s.token = ? AND s.expires_at > ?`).get(token, Date.now());
  if (!row || !config.allowedEmails.includes(row.email)) return null;
  return row;
}

function requireAdmin(req, res, next) {
  const user = sessionUser(req);
  if (!user) return res.status(401).json({ error: 'Non connecté' });
  req.user = user;
  next();
}

// ---------- accès écran (tablette) ----------
function displayToken() {
  // changer le mot de passe invalide automatiquement les tablettes connectées
  return crypto.createHmac('sha256', config.sessionSecret).update(`display:${config.displayPassword}`).digest('hex');
}

function isDisplayAuthed(req) {
  if (sessionUser(req)) return true; // un parent connecté peut voir l'écran
  if (!config.displayPassword) return false;
  const c = req.cookies && req.cookies[DISPLAY_COOKIE];
  if (!c) return false;
  const expected = displayToken();
  return c.length === expected.length && crypto.timingSafeEqual(Buffer.from(c), Buffer.from(expected));
}

function requireDisplay(req, res, next) {
  if (!isDisplayAuthed(req)) return res.status(401).json({ error: 'Accès écran refusé' });
  next();
}

// ---------- routes ----------
const router = express.Router();

router.get('/auth/google', (req, res) => {
  if (!config.googleClientId) return res.status(500).send('GOOGLE_CLIENT_ID non configuré');
  const url = oauthClient().generateAuthUrl({
    scope: BASE_SCOPES,
    prompt: 'select_account',
    state: 'login',
    include_granted_scopes: true,
  });
  res.redirect(url);
});

// Autorisation complémentaire pour lire Google Agenda (refresh token)
router.get('/auth/google/calendar', (req, res) => {
  const user = sessionUser(req);
  if (!user) return res.redirect('/login');
  const url = oauthClient().generateAuthUrl({
    scope: [...BASE_SCOPES, CALENDAR_SCOPE],
    access_type: 'offline',
    prompt: 'consent',
    login_hint: user.email,
    include_granted_scopes: true,
    state: 'calendar',
  });
  res.redirect(url);
});

router.get('/auth/google/callback', async (req, res) => {
  try {
    if (req.query.error) return res.redirect(`/login?error=${encodeURIComponent(req.query.error)}`);
    const client = oauthClient();
    const { tokens } = await client.getToken(String(req.query.code || ''));
    const ticket = await client.verifyIdToken({ idToken: tokens.id_token, audience: config.googleClientId });
    const p = ticket.getPayload();
    const email = (p.email || '').toLowerCase();
    if (!p.email_verified || !config.allowedEmails.includes(email)) {
      return res.redirect('/login?error=not_allowed');
    }
    const hasCal = (tokens.scope || '').includes(CALENDAR_SCOPE);
    db.prepare(`INSERT INTO users(email, name, picture, last_login) VALUES (?,?,?,datetime('now'))
                ON CONFLICT(email) DO UPDATE SET name = excluded.name, picture = excluded.picture, last_login = excluded.last_login`)
      .run(email, p.name || email, p.picture || null);
    if (tokens.refresh_token) {
      db.prepare('UPDATE users SET refresh_token = ?, calendar_scope = ? WHERE email = ?').run(tokens.refresh_token, hasCal ? 1 : 0, email);
    } else if (hasCal) {
      db.prepare('UPDATE users SET calendar_scope = 1 WHERE email = ?').run(email);
    }
    autoLinkMember(email, p.given_name);
    createSession(res, email);
    res.redirect(req.query.state === 'calendar' ? '/#/agendas' : '/');
  } catch (e) {
    console.error('[auth] callback', e.message);
    res.redirect('/login?error=oauth');
  }
});

// Associe automatiquement le compte à « Papa » / « Maman » à la première connexion
function autoLinkMember(email, givenName) {
  const u = db.prepare('SELECT member_id FROM users WHERE email = ?').get(email);
  if (u && u.member_id) return;
  const idx = config.allowedEmails.indexOf(email);
  const parents = db.prepare("SELECT id FROM members WHERE role = 'parent' ORDER BY position").all();
  const m = parents[idx];
  if (m) db.prepare('UPDATE users SET member_id = ? WHERE email = ?').run(m.id, email);
}

router.post('/auth/logout', (req, res) => {
  const token = req.cookies && req.cookies[SESSION_COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.json({ ok: true });
});

// Connexion de développement (uniquement si DEV_LOGIN=1, jamais en production)
if (config.devLogin) {
  console.warn('[auth] ⚠️  DEV_LOGIN actif : /auth/dev?email=… permet de se connecter sans Google');
  router.get('/auth/dev', (req, res) => {
    const email = String(req.query.email || config.allowedEmails[0] || '').toLowerCase();
    if (!config.allowedEmails.includes(email)) return res.status(403).send('Email non autorisé');
    db.prepare(`INSERT INTO users(email, name, last_login) VALUES (?,?,datetime('now'))
                ON CONFLICT(email) DO UPDATE SET last_login = excluded.last_login`).run(email, email.split('@')[0]);
    autoLinkMember(email);
    createSession(res, email);
    res.redirect('/');
  });
}

// Écran : login par mot de passe
const attempts = new Map();
router.post('/display/login', express.urlencoded({ extended: false }), express.json(), (req, res) => {
  const ip = req.ip;
  const a = attempts.get(ip) || { n: 0, until: 0 };
  if (a.until > Date.now()) return res.status(429).json({ error: 'Trop d\'essais, réessaie dans une minute' });
  const pwd = String((req.body && req.body.password) || '');
  const ok = config.displayPassword &&
    crypto.timingSafeEqual(
      crypto.createHash('sha256').update(pwd).digest(),
      crypto.createHash('sha256').update(config.displayPassword).digest());
  if (!ok) {
    a.n += 1;
    if (a.n >= 5) { a.until = Date.now() + 60000; a.n = 0; }
    attempts.set(ip, a);
    return res.status(401).json({ error: 'Mot de passe incorrect' });
  }
  attempts.delete(ip);
  res.cookie(DISPLAY_COOKIE, displayToken(), cookieOpts(400 * 86400000));
  res.json({ ok: true });
});

// purge des sessions expirées
setInterval(() => db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()), 3600000).unref();

module.exports = { router, requireAdmin, requireDisplay, sessionUser, isDisplayAuthed, oauthClient, CALENDAR_SCOPE };
