'use strict';
/*
 * Module Dépenses — tickets de CB / tickets de caisse.
 *  - saisie (montant, date, commerçant, objet, catégorie, qui a payé, moyen de paiement), photo du ticket
 *  - scan : photo → OCR (tesseract, français) → montant / date / commerçant pré-remplis
 *  - pointage : on coche les dépenses prises en compte en faisant les comptes (archivées, réversible)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const express = require('express');
const { db, DATA_DIR } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  merchant TEXT,
  label TEXT,
  category TEXT,
  payer_member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
  method TEXT NOT NULL DEFAULT 'cb',          -- cb | especes | cheque | virement | autre
  note TEXT,
  receipt TEXT,                               -- chemin relatif sous data/receipts
  ocr_text TEXT,
  checked_at TEXT,                            -- pointée (prise en compte dans les comptes)
  checked_by TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS expenses_day ON expenses(day);
CREATE INDEX IF NOT EXISTS expenses_checked ON expenses(checked_at);
`);

const RECEIPTS = path.join(DATA_DIR, 'receipts');
const TMP = path.join(RECEIPTS, 'tmp');
fs.mkdirSync(TMP, { recursive: true });
const OCR_LANG = process.env.OCR_LANG || 'fra';
const METHODS = ['cb', 'especes', 'cheque', 'virement', 'autre'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

let parser = null;
const getParser = async () => (parser ||= await import('../public/admin/expense-parse.mjs'));

// ---------------------------------------------------------------- OCR
let ocrAvailable = null;
function hasOcr() {
  if (ocrAvailable == null) {
    try {
      const r = spawnSync('tesseract', ['--list-langs'], { encoding: 'utf8', timeout: 5000 });
      ocrAvailable = r.status === 0 && new RegExp(`^${OCR_LANG.split('+')[0]}$`, 'm').test(`${r.stdout}${r.stderr}`);
    } catch { ocrAvailable = false; }
    if (!ocrAvailable) console.warn('[dépenses] tesseract (langue fra) introuvable : lecture automatique des tickets désactivée');
  }
  return ocrAvailable;
}
function tesseract(file, psm) {
  return new Promise((resolve) => {
    const p = spawn('tesseract', [file, 'stdout', '-l', OCR_LANG, '--psm', String(psm)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => { p.kill('SIGKILL'); resolve(''); }, 45000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => { clearTimeout(timer); resolve(''); });
    p.on('close', () => { clearTimeout(timer); resolve(out); });
  });
}
/** Lit le ticket : psm 4 (colonne de texte), et psm 6 en secours si le montant n'est pas trouvé. */
async function ocr(file) {
  if (!hasOcr()) return { ok: false, text: '', guess: null };
  const { parseReceipt } = await getParser();
  let text = await tesseract(file, 4);
  let guess = parseReceipt(text);
  if (guess.amount == null || guess.confidence.amount < 0.7) {
    const t2 = await tesseract(file, 6);
    const g2 = parseReceipt(t2);
    if ((g2.confidence.amount || 0) > (guess.confidence.amount || 0)) {
      guess = { ...g2, date: g2.date || guess.date, merchant: guess.confidence.merchant >= g2.confidence.merchant ? guess.merchant : g2.merchant };
      text = t2;
    }
  }
  return { ok: true, text: text.trim(), guess };
}

// ---------------------------------------------------------------- fichiers
function sniff(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return 'webp';
  return null;
}
const TMP_RE = /^tmp\/[a-f0-9]{24}\.(jpg|png|webp)$/;
const FILE_RE = /^\d{4}\/\d{2}\/[a-f0-9]{24}\.(jpg|png|webp)$/;
const abs = (rel) => path.join(RECEIPTS, rel);

/** Un ticket scanné reste dans tmp/ tant que la dépense n'est pas enregistrée. */
function keepReceipt(rel, day) {
  if (!rel) return null;
  if (FILE_RE.test(rel) && fs.existsSync(abs(rel))) return rel;
  if (!TMP_RE.test(rel) || !fs.existsSync(abs(rel))) return null;
  const dir = `${day.slice(0, 4)}/${day.slice(5, 7)}`;
  fs.mkdirSync(path.join(RECEIPTS, dir), { recursive: true });
  const dest = `${dir}/${path.basename(rel)}`;
  fs.renameSync(abs(rel), abs(dest));
  return dest;
}
function dropReceipt(rel) {
  if (rel && (FILE_RE.test(rel) || TMP_RE.test(rel))) fs.rm(abs(rel), { force: true }, () => {});
}
function cleanTmp() {
  const limit = Date.now() - 24 * 3600e3;
  for (const f of fs.readdirSync(TMP)) {
    const p = path.join(TMP, f);
    try { if (fs.statSync(p).mtimeMs < limit) fs.rmSync(p, { force: true }); } catch { /* déjà supprimé */ }
  }
}
setInterval(cleanTmp, 6 * 3600e3).unref();

// ---------------------------------------------------------------- données
class BadRequest extends Error {}
const bad = (m) => { throw new BadRequest(m); };
const wrap = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out);
  } catch (e) {
    if (e instanceof BadRequest) return res.status(400).json({ error: e.message });
    console.error('[dépenses]', e);
    res.status(500).json({ error: e.message || 'Erreur serveur' });
  }
};
const out = (r) => r && ({ ...r, amount: r.amount_cents / 100 });
const byId = (id) => db.prepare('SELECT * FROM expenses WHERE id = ?').get(Number(id));
const str = (v, n) => (v == null ? null : String(v).trim().slice(0, n) || null);

function fields(b, cur = {}) {
  const f = {};
  if ('amount' in b || !cur.id) {
    const a = Number(String(b.amount ?? '').replace(',', '.'));
    if (!Number.isFinite(a) || a <= 0 || a >= 100000) bad('Montant invalide');
    f.amount_cents = Math.round(a * 100);
  }
  if ('day' in b || !cur.id) {
    const d = b.day || new Date().toISOString().slice(0, 10);
    if (!DAY_RE.test(d)) bad('Date invalide');
    f.day = d;
  }
  if ('merchant' in b) f.merchant = str(b.merchant, 80);
  if ('label' in b) f.label = str(b.label, 120);
  if ('note' in b) f.note = str(b.note, 500);
  if ('category' in b) f.category = str(b.category, 30);
  if ('method' in b) f.method = METHODS.includes(b.method) ? b.method : 'cb';
  if ('payer_member_id' in b) {
    const id = b.payer_member_id == null || b.payer_member_id === '' ? null : Number(b.payer_member_id);
    if (id != null && !db.prepare('SELECT 1 FROM members WHERE id = ?').get(id)) bad('Membre inconnu');
    f.payer_member_id = id;
  }
  if ('ocr_text' in b) f.ocr_text = str(b.ocr_text, 8000);
  if (!f.merchant && !cur.merchant && !f.label && !cur.label) bad('Indique le commerçant ou l\'objet');
  return f;
}

let broadcast = () => {};
let notifier = null;
const notify = () => (notifier ||= require('./notify'));

function create(b, user) {
  const f = fields(b);
  if (!('payer_member_id' in f)) f.payer_member_id = user.member_id || null;
  f.receipt = keepReceipt(b.receipt, f.day);
  f.created_by = user.email;
  const cols = Object.keys(f);
  const r = db.prepare(`INSERT INTO expenses(${cols.join(',')}) VALUES (${cols.map((c) => `@${c}`).join(',')})`).run(f);
  return byId(r.lastInsertRowid);
}

function stateFor(query = {}) {
  const months = Math.min(Math.max(Number(query.months) || 6, 1), 120);
  const since = new Date(); since.setMonth(since.getMonth() - months); since.setDate(1);
  const items = db.prepare(`SELECT * FROM expenses WHERE checked_at IS NULL OR day >= ? ORDER BY day DESC, id DESC`)
    .all(since.toISOString().slice(0, 10)).map(out);
  // mémoire des commerçants : catégorie la plus utilisée, pour l'autocomplétion et la saisie rapide
  const merchants = db.prepare(`SELECT merchant, category, COUNT(*) AS n, MAX(day) AS last FROM expenses
    WHERE merchant IS NOT NULL GROUP BY lower(merchant), category ORDER BY n DESC, last DESC`).all();
  const seen = new Set(); const mem = [];
  for (const m of merchants) { const k = m.merchant.toLowerCase(); if (!seen.has(k)) { seen.add(k); mem.push(m); } }
  return { items, merchants: mem.slice(0, 300), ocr: hasOcr(), months };
}

// ---------------------------------------------------------------- routes (/api/expenses)
const router = express.Router();
const raw = express.raw({ type: ['image/*', 'application/octet-stream'], limit: '15mb' });

router.get('/', wrap((req) => stateFor(req.query)));

router.post('/', wrap((req) => {
  const e = create(req.body || {}, req.user);
  broadcast('expenses', req.user.email);
  notify().fire('expense', req.user.email, out(e));
  return out(e);
}));

router.post('/batch', wrap((req) => {
  const list = Array.isArray(req.body?.items) ? req.body.items.slice(0, 100) : bad('Liste vide');
  const made = [];
  db.transaction(() => { for (const b of list) made.push(create(b, req.user)); })();
  broadcast('expenses', req.user.email);
  for (const e of made) notify().fire('expense', req.user.email, out(e));
  return made.map(out);
}));

router.put('/:id', wrap((req) => {
  const cur = byId(req.params.id) || bad('Dépense introuvable');
  const b = req.body || {};
  const f = fields(b, cur);
  if ('receipt' in b && b.receipt !== cur.receipt) {
    const kept = keepReceipt(b.receipt, f.day || cur.day);
    if (cur.receipt && cur.receipt !== kept) dropReceipt(cur.receipt);
    f.receipt = kept;
  }
  f.updated_at = new Date().toISOString();
  const cols = Object.keys(f);
  db.prepare(`UPDATE expenses SET ${cols.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ ...f, id: cur.id });
  broadcast('expenses', req.user.email);
  return out(byId(cur.id));
}));

router.delete('/:id', wrap((req) => {
  const cur = byId(req.params.id) || bad('Dépense introuvable');
  db.prepare('DELETE FROM expenses WHERE id = ?').run(cur.id);
  dropReceipt(cur.receipt);
  broadcast('expenses', req.user.email);
  return { ok: true };
}));

// pointer / dépointer une ou plusieurs dépenses
router.post('/check', wrap((req) => {
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean);
  if (!ids.length) bad('Aucune dépense');
  const on = req.body.checked !== false;
  const stmt = on
    ? db.prepare('UPDATE expenses SET checked_at = ?, checked_by = ? WHERE id = ? AND checked_at IS NULL')
    : db.prepare('UPDATE expenses SET checked_at = NULL, checked_by = NULL WHERE id = ?');
  const now = new Date().toISOString();
  let n = 0;
  db.transaction(() => { for (const id of ids) n += (on ? stmt.run(now, req.user.email, id) : stmt.run(id)).changes; })();
  broadcast('expenses', req.user.email);
  return { changed: n };
}));

// scan : enregistre la photo (temporaire) et lit le ticket
router.post('/scan', raw, wrap(async (req) => {
  const buf = req.body;
  if (!Buffer.isBuffer(buf) || !buf.length) bad('Photo manquante');
  const ext = sniff(buf) || bad('Format d\'image non reconnu (JPEG, PNG ou WebP)');
  const rel = `tmp/${crypto.randomBytes(12).toString('hex')}.${ext}`;
  fs.writeFileSync(abs(rel), buf);
  const r = req.query.ocr === '0' ? { ok: false, text: '', guess: null } : await ocr(abs(rel));
  return { receipt: rel, ocr: r.ok, text: r.text, guess: r.guess };
}));

router.get('/receipt/*path', (req, res) => {
  const rel = [].concat(req.params.path).join('/');
  if (!(FILE_RE.test(rel) || TMP_RE.test(rel)) || !fs.existsSync(abs(rel))) return res.status(404).end();
  res.set('Cache-Control', 'private, max-age=86400');
  res.sendFile(abs(rel));
});

router.get('/export.csv', (req, res) => {
  const status = req.query.status || 'all';
  const where = status === 'open' ? 'WHERE checked_at IS NULL' : status === 'done' ? 'WHERE checked_at IS NOT NULL' : '';
  const rows = db.prepare(`SELECT e.*, m.name AS payer FROM expenses e LEFT JOIN members m ON m.id = e.payer_member_id ${where} ORDER BY day, id`).all();
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines = [['Date', 'Montant', 'Commerçant', 'Objet', 'Catégorie', 'Payé par', 'Moyen', 'Pointée le', 'Note'].map(q).join(';')];
  for (const r of rows) {
    lines.push([r.day.split('-').reverse().join('/'), (r.amount_cents / 100).toFixed(2).replace('.', ','), r.merchant, r.label, r.category,
      r.payer, r.method, r.checked_at ? r.checked_at.slice(0, 10).split('-').reverse().join('/') : '', r.note].map(q).join(';'));
  }
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="depenses-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`﻿${lines.join('\r\n')}\r\n`);
});

module.exports = { router, setBroadcast: (fn) => { broadcast = fn; }, ocr, hasOcr, stateFor, keepReceipt, RECEIPTS };
