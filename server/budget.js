'use strict';
/*
 * Module Comptes — tableau de bord des fichiers Google Drive « Compte joint AAAA » et « Suivi Livrets AAAA ».
 *  - lecture seule : compte de service Google, droit drive.readonly, uniquement les fichiers partagés avec lui
 *  - les années suivantes sont prises en compte dès que leur fichier est partagé
 *  - bilans personnalisables enregistrés en base
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { JWT } = require('google-auth-library');
const { db, DATA_DIR, getSetting, setSetting } = require('./db');
const { readWorkbook } = require('./xlsx-lite');
const { PARSER_VERSION, fileKind, parseJoint, parseLivrets, norm } = require('./budget-parse');
const { cleanReport, runReport, DEFAULT_REPORTS } = require('./budget-report');

db.exec(`
CREATE TABLE IF NOT EXISTS budget_files (
  id TEXT PRIMARY KEY,                       -- id Google Drive
  kind TEXT NOT NULL,                        -- joint | livrets
  year INTEGER NOT NULL,
  name TEXT NOT NULL,
  modified TEXT NOT NULL,
  parser INTEGER NOT NULL,
  data TEXT NOT NULL,                        -- JSON (budget-parse.js)
  synced_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS budget_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  def TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0
);
`);
if (!getSetting('budget_reports_seeded')) {
  const ins = db.prepare('INSERT INTO budget_reports(def, position) VALUES (?, ?)');
  DEFAULT_REPORTS.forEach((r, i) => ins.run(JSON.stringify(cleanReport(r)), i));
  setSetting('budget_reports_seeded', true);
}

class BadRequest extends Error {}
const bad = (m) => { throw new BadRequest(m); };

// ---------------------------------------------------------------- accès Google
const KEY_FILE = path.join(DATA_DIR, 'google-service-account.json');
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const SHEET = 'application/vnd.google-apps.spreadsheet';
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_BYTES = 20 * 1024 * 1024;
const REFRESH_MS = 15 * 60000;

let client = null;
function readKey() {
  try { return JSON.parse(fs.readFileSync(KEY_FILE, 'utf8')); } catch { return null; }
}
function checkKey(k) {
  if (!k || k.type !== 'service_account' || !/^[^@\s]+@[^@\s]+\.gserviceaccount\.com$/.test(k.client_email || '')) {
    bad('Ce n\'est pas la clé JSON d\'un compte de service Google');
  }
  try { crypto.createPrivateKey(k.private_key); } catch { bad('La clé privée de ce fichier est illisible : téléchargez une nouvelle clé JSON'); }
  return { type: k.type, client_email: k.client_email, private_key: k.private_key };
}

async function gfetch(url) {
  const key = readKey() || bad('Aucune clé Google enregistrée');
  if (!client || client.email !== key.client_email) client = new JWT({ email: key.client_email, key: key.private_key, scopes: [SCOPE] });
  let token;
  try { ({ token } = await client.getAccessToken()); } catch (e) {
    client = null;
    throw new Error(/invalid_grant|account not found|invalid.*signature/i.test(e.message)
      ? 'Google refuse cette clé : elle a peut-être été supprimée. Importez-en une nouvelle.' : `Connexion à Google impossible (${e.message})`);
  }
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(45000) });
  if (r.ok) return r;
  const body = await r.text();
  if (/accessNotConfigured|SERVICE_DISABLED|has not been used/i.test(body)) throw new Error('L\'API Google Drive n\'est pas activée dans le projet Google Cloud');
  throw new Error(`Google Drive : HTTP ${r.status}`);
}

async function listFiles() {
  const files = [];
  let pageToken = '';
  do {
    const p = new URLSearchParams({
      q: `trashed = false and (mimeType = '${SHEET}' or mimeType = '${XLSX}')`,
      fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,size)', pageSize: '200', orderBy: 'modifiedTime desc',
    });
    if (pageToken) p.set('pageToken', pageToken);
    const d = await (await gfetch(`${DRIVE}?${p}`)).json();
    files.push(...(d.files || []));
    pageToken = d.nextPageToken || '';
  } while (pageToken && files.length < 1000);
  // un seul fichier par type et par année : le plus récemment modifié
  const seen = new Set();
  return files.map((f) => ({ ...f, ...fileKind(f.name) })).filter((f) => {
    const k = `${f.kind}${f.year}`;
    if (!f.kind || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function download(f) {
  if (Number(f.size) > MAX_BYTES && f.mimeType === XLSX) throw new Error('fichier trop volumineux');
  const url = f.mimeType === SHEET ? `${DRIVE}/${encodeURIComponent(f.id)}/export?mimeType=${encodeURIComponent(XLSX)}` : `${DRIVE}/${encodeURIComponent(f.id)}?alt=media`;
  return Buffer.from(await (await gfetch(url)).arrayBuffer());
}

/** Enregistre un classeur lu (aussi utilisé par les tests). */
function store(f, buf) {
  const sheets = readWorkbook(buf);
  const data = f.kind === 'joint' ? parseJoint(sheets, f.year) : parseLivrets(sheets);
  db.prepare(`INSERT OR REPLACE INTO budget_files(id, kind, year, name, modified, parser, data, synced_at) VALUES (?,?,?,?,?,?,?,?)`)
    .run(f.id, f.kind, f.year, f.name, f.modifiedTime, PARSER_VERSION, JSON.stringify(data), new Date().toISOString());
}

let running = null;
let last = { at: 0, errors: [] };
async function doSync() {
  const files = await listFiles();
  const errors = [];
  let changed = 0;
  for (const f of files) {
    const cur = db.prepare('SELECT modified, parser FROM budget_files WHERE id = ?').get(f.id);
    if (cur && cur.modified === f.modifiedTime && cur.parser === PARSER_VERSION) continue;
    try { store(f, await download(f)); changed += 1; } catch (e) {
      console.error(`[comptes] ${e.message}`);
      errors.push(`${f.name} : ${e.message}`);
    }
  }
  // un fichier qui n'est plus partagé disparaît aussi de l'appli
  const ids = new Set(files.map((f) => f.id));
  for (const { id } of db.prepare('SELECT id FROM budget_files').all()) if (!ids.has(id)) db.prepare('DELETE FROM budget_files WHERE id = ?').run(id);
  last = { at: Date.now(), errors };
  return { files: files.length, changed, errors };
}
function sync() {
  running ||= doSync().catch((e) => { last = { at: Date.now(), errors: [e.message] }; throw e; }).finally(() => { running = null; });
  return running;
}
function startBudgetSync() {
  const run = () => { if (fs.existsSync(KEY_FILE)) sync().catch((e) => console.error('[comptes]', e.message)); };
  setTimeout(run, 8000).unref();
  setInterval(run, REFRESH_MS).unref();
}

// ---------------------------------------------------------------- lecture des données
const rows = (kind) => db.prepare('SELECT * FROM budget_files WHERE kind = ? ORDER BY year').all(kind).map((r) => ({ year: r.year, ...JSON.parse(r.data) }));
const allMonths = () => rows('joint').flatMap((f) => f.months);

/** Mois affiché par défaut : le dernier où une dépense est notée, ou le mois du calendrier si son onglet existe déjà. */
function currentKey(months, now = new Date()) {
  const cal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const used = months.filter((m) => m.key === cal || m.tx.some((t) => t.amount)).map((m) => m.key);
  return used.sort().at(-1) || months.map((m) => m.key).sort()[0] || null;
}
function status() {
  const key = readKey();
  return {
    configured: !!key, email: key?.client_email || null,
    files: db.prepare('SELECT name, kind, year, modified, synced_at FROM budget_files ORDER BY year DESC, kind').all(),
    checked_at: last.at ? new Date(last.at).toISOString() : null, errors: last.errors,
  };
}
const reports = () => db.prepare('SELECT * FROM budget_reports ORDER BY position, id').all().map((r) => ({ id: r.id, ...JSON.parse(r.def) }));

// ---------------------------------------------------------------- routes (/api/budget) — parents connectés uniquement
const wrap = (fn) => async (req, res) => {
  try { res.json(await fn(req)); } catch (e) {
    if (!(e instanceof BadRequest)) console.error('[comptes]', e.message);
    res.status(e instanceof BadRequest ? 400 : 502).json({ error: e.message || 'Erreur serveur' });
  }
};
const router = express.Router();
router.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

router.get('/', wrap((req) => {
  const months = allMonths();
  const current = currentKey(months);
  const key = months.some((m) => m.key === req.query.m) ? req.query.m : current;
  return { status: status(), current, months: months.map((m) => m.key), month: months.find((m) => m.key === key) || null };
}));
router.get('/savings', wrap((req) => {
  const list = rows('livrets');
  const started = list.filter((f) => f.started);
  const f = list.find((x) => x.year === Number(req.query.y)) || started.at(-1) || list.at(-1);
  return { years: list.map((x) => x.year), savings: f || null };
}));
router.post('/sync', wrap(async () => ({ ...(await sync()), status: status() })));

router.put('/key', wrap(async (req) => {
  const key = checkKey(req.body);
  fs.writeFileSync(`${KEY_FILE}.tmp`, JSON.stringify(key), { mode: 0o600 });
  fs.renameSync(`${KEY_FILE}.tmp`, KEY_FILE);
  client = null;
  await sync().catch(() => null); // l'erreur éventuelle est dans status()
  return status();
}));
router.delete('/key', wrap(() => {
  fs.rmSync(KEY_FILE, { force: true });
  client = null;
  db.prepare('DELETE FROM budget_files').run();
  last = { at: 0, errors: [] };
  return status();
}));

const clean = (b) => { try { return cleanReport(b); } catch (e) { return bad(e.message); } };
function results(list) {
  const months = allMonths();
  const current = currentKey(months);
  return list.map((r) => ({ ...r, result: current ? runReport(r, months, current) : null }));
}
router.get('/reports', wrap(() => {
  const months = allMonths();
  // lignes proposées dans le formulaire, par rubrique
  const categories = {};
  for (const s of ['variable', 'fixed', 'debts', 'savings', 'resources']) {
    const seen = new Map();
    for (const m of [...months].reverse()) for (const l of m[s].lines) if ((l.actual || l.planned) && !seen.has(norm(l.label))) seen.set(norm(l.label), l.label);
    categories[s] = [...seen].map(([key, label]) => ({ key, label }));
  }
  return { reports: results(reports()), months: months.map((m) => m.key), categories };
}));
router.post('/reports', wrap((req) => {
  const r = clean(req.body);
  const pos = db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM budget_reports').get().p;
  const { lastInsertRowid } = db.prepare('INSERT INTO budget_reports(def, position) VALUES (?, ?)').run(JSON.stringify(r), pos);
  return { id: Number(lastInsertRowid) };
}));
router.put('/reports/:id', wrap((req) => {
  const { changes } = db.prepare('UPDATE budget_reports SET def = ? WHERE id = ?').run(JSON.stringify(clean(req.body)), Number(req.params.id));
  if (!changes) bad('Bilan introuvable');
  return { ok: true };
}));
router.delete('/reports/:id', wrap((req) => {
  db.prepare('DELETE FROM budget_reports WHERE id = ?').run(Number(req.params.id));
  return { ok: true };
}));

module.exports = { router, startBudgetSync, store, currentKey };
