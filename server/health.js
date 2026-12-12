'use strict';
/*
 * Module Santé — suivi de la fièvre et des prises de médicaments
 * (fusion de l'ancienne appli « Sick » dans le tableau familial).
 *
 *  - API REST sous /api/health (session parent)
 *  - temps réel : Server-Sent Events sur /api/health/events
 *  - notifications : « prochaine prise possible » et rappel de reprise de température
 *  - résumé pour l'écran de la maison (displaySummary)
 */
const express = require('express');
const { db, getSetting, setSetting } = require('./db');
const push = require('./push');
const notify = require('./notify');
/** Une saisie « maintenant » (ou dans les 3 dernières heures) prévient l'autre parent ; pas une saisie après coup. */
const recent = (iso) => Math.abs(Date.now() - new Date(iso).getTime()) < 3 * 3600000;

const H = 3600e3;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

class BadRequest extends Error {}
const bad = (msg) => { throw new BadRequest(msg); };
const nowIso = () => new Date().toISOString();
const str = (v, max = 500) => (v == null ? null : String(v).slice(0, max).trim() || null);
function num(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : bad(`Nombre invalide : ${v}`);
}
function isoOrNow(v) {
  if (!v) return nowIso();
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) bad('Date invalide');
  if (d.getTime() > Date.now() + 10 * 60000) bad('La date est dans le futur');
  return d.toISOString();
}
const color = (v, fallback) => (COLOR_RE.test(v || '') ? v : fallback);

const wrap = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (!res.headersSent) res.status(req.method === 'POST' ? 201 : 200).json(out);
  } catch (e) {
    if (e instanceof BadRequest) return res.status(400).json({ error: e.message });
    console.error('[santé]', e);
    res.status(500).json({ error: e.message || 'Erreur serveur' });
  }
};

// ---------------------------------------------------------------- réglages
function healthSettings() {
  return {
    notify_next_dose: getSetting('health_notify_next_dose', true),
    temp_reminder_h: getSetting('health_temp_reminder_h', 4),     // 0 = désactivé
    quiet_night: getSetting('health_quiet_night', true),          // pas de notification pendant la nuit de l'écran
    show_on_display: getSetting('health_show_on_display', true),
  };
}

// ---------------------------------------------------------------- temps réel (SSE)
const clients = new Set();
function broadcast(kind, by) {
  const msg = `event: change\ndata: ${JSON.stringify({ kind, by: by || null, at: nowIso() })}\n\n`;
  for (const res of clients) res.write(msg);
}
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000).unref();

// ---------------------------------------------------------------- routes
const router = express.Router();

router.get('/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 5000\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
});

// État complet (volumes minuscules : une famille, quelques semaines)
router.get('/state', wrap((req) => {
  const days = Math.min(Math.max(parseInt(req.query.days || '45', 10) || 45, 1), 3650);
  const since = new Date(Date.now() - days * 864e5).toISOString();
  return {
    serverTime: nowIso(),
    days,
    settings: healthSettings(),
    members: db.prepare('SELECT * FROM members ORDER BY position, id').all(),
    medications: db.prepare(`SELECT m.*, (SELECT COUNT(*) FROM intakes i WHERE i.medication_id = m.id) AS uses
      FROM medications m ORDER BY m.archived, uses DESC, m.name`).all(),
    temperatures: db.prepare('SELECT * FROM temperatures WHERE taken_at >= ? ORDER BY taken_at').all(since),
    intakes: db.prepare('SELECT * FROM intakes WHERE taken_at >= ? ORDER BY taken_at').all(since),
    growth: db.prepare('SELECT * FROM growth ORDER BY measured_on, id').all(), // tout l'historique (quelques mesures par an)
  };
}));

// Résumé « qui est malade en ce moment » (page Aujourd'hui)
router.get('/summary', wrap(() => displaySummary(true)));

router.put('/settings', wrap((req) => {
  const b = req.body || {};
  if ('notify_next_dose' in b) setSetting('health_notify_next_dose', !!b.notify_next_dose);
  if ('temp_reminder_h' in b) setSetting('health_temp_reminder_h', Math.min(24, Math.max(0, Number(b.temp_reminder_h) || 0)));
  if ('quiet_night' in b) setSetting('health_quiet_night', !!b.quiet_night);
  if ('show_on_display' in b) setSetting('health_show_on_display', !!b.show_on_display);
  broadcast('settings', req.user.email);
  return healthSettings();
}));

// --- médicaments
function medFields(b, cur = {}) {
  const m = { ...cur, ...b };
  return {
    name: str(m.name, 80) || bad('Nom requis'),
    detail: str(m.detail, 160),
    unit: str(m.unit, 16),
    default_dose: num(m.default_dose),
    min_interval_h: (() => { const v = num(m.min_interval_h); return v && v > 0 ? Math.min(v, 168) : null; })(),
    color: color(m.color, cur.color || '#0ea5e9'),
    archived: m.archived ? 1 : 0,
  };
}
router.post('/medications', wrap((req) => {
  const f = medFields(req.body);
  const r = db.prepare(`INSERT INTO medications (name, detail, unit, default_dose, min_interval_h, color)
    VALUES (@name,@detail,@unit,@default_dose,@min_interval_h,@color)`).run(f);
  broadcast('medications', req.user.email);
  return db.prepare('SELECT * FROM medications WHERE id = ?').get(r.lastInsertRowid);
}));
router.put('/medications/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM medications WHERE id = ?').get(Number(req.params.id)) || bad('Médicament introuvable');
  const f = { ...medFields(req.body, cur), id: cur.id };
  db.prepare(`UPDATE medications SET name=@name, detail=@detail, unit=@unit, default_dose=@default_dose,
    min_interval_h=@min_interval_h, color=@color, archived=@archived WHERE id=@id`).run(f);
  broadcast('medications', req.user.email);
  return db.prepare('SELECT * FROM medications WHERE id = ?').get(cur.id);
}));
router.delete('/medications/:id', wrap((req) => {
  const id = Number(req.params.id);
  const used = db.prepare('SELECT COUNT(*) AS n FROM intakes WHERE medication_id = ?').get(id).n;
  // on garde l'historique : archivage au lieu de suppression
  if (used > 0) db.prepare('UPDATE medications SET archived = 1 WHERE id = ?').run(id);
  else db.prepare('DELETE FROM medications WHERE id = ?').run(id);
  broadcast('medications', req.user.email);
  return { ok: true, archived: used > 0 };
}));

// --- températures
const memberExists = (id) => db.prepare('SELECT id FROM members WHERE id = ?').get(Number(id)) || bad('Membre inconnu');
function tempFields(b) {
  memberExists(b.member_id);
  const value = num(b.value);
  if (!(value >= 32 && value <= 44)) bad('Température hors limites (32–44 °C)');
  return {
    member_id: Number(b.member_id),
    value: Math.round(value * 10) / 10,
    taken_at: isoOrNow(b.taken_at),
    method: str(b.method, 30),
    note: str(b.note),
  };
}
router.post('/temperatures', wrap((req) => {
  const f = { ...tempFields(req.body || {}), created_by: req.user.email };
  const r = db.prepare(`INSERT INTO temperatures (member_id, value, taken_at, method, note, created_by)
    VALUES (@member_id,@value,@taken_at,@method,@note,@created_by)`).run(f);
  broadcast('temperatures', req.user.email);
  const row = db.prepare('SELECT * FROM temperatures WHERE id = ?').get(r.lastInsertRowid);
  if (recent(row.taken_at)) notify.fire('temperature', req.user.email, row);
  return row;
}));
router.put('/temperatures/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM temperatures WHERE id = ?').get(Number(req.params.id)) || bad('Mesure introuvable');
  const f = { ...tempFields({ ...cur, ...req.body }), id: cur.id };
  db.prepare('UPDATE temperatures SET member_id=@member_id, value=@value, taken_at=@taken_at, method=@method, note=@note WHERE id=@id').run(f);
  broadcast('temperatures', req.user.email);
  return db.prepare('SELECT * FROM temperatures WHERE id = ?').get(cur.id);
}));
router.delete('/temperatures/:id', wrap((req) => {
  db.prepare('DELETE FROM temperatures WHERE id = ?').run(Number(req.params.id));
  broadcast('temperatures', req.user.email);
  return { ok: true };
}));

// --- prises de médicaments
function intakeFields(b) {
  memberExists(b.member_id);
  const med = db.prepare('SELECT * FROM medications WHERE id = ?').get(Number(b.medication_id)) || bad('Médicament inconnu');
  const dose = num(b.dose);
  if (dose != null && !(dose > 0)) bad('Dose invalide');
  return {
    member_id: Number(b.member_id),
    medication_id: med.id,
    dose,
    unit: str(b.unit, 16) || med.unit,
    taken_at: isoOrNow(b.taken_at),
    note: str(b.note),
  };
}
router.post('/intakes', wrap((req) => {
  const f = { ...intakeFields(req.body || {}), created_by: req.user.email };
  const r = db.prepare(`INSERT INTO intakes (member_id, medication_id, dose, unit, taken_at, note, created_by)
    VALUES (@member_id,@medication_id,@dose,@unit,@taken_at,@note,@created_by)`).run(f);
  broadcast('intakes', req.user.email);
  const row = db.prepare('SELECT * FROM intakes WHERE id = ?').get(r.lastInsertRowid);
  if (recent(row.taken_at)) notify.fire('intake', req.user.email, row);
  return row;
}));
router.put('/intakes/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM intakes WHERE id = ?').get(Number(req.params.id)) || bad('Prise introuvable');
  const f = { ...intakeFields({ ...cur, ...req.body }), id: cur.id };
  db.prepare(`UPDATE intakes SET member_id=@member_id, medication_id=@medication_id, dose=@dose, unit=@unit,
    taken_at=@taken_at, note=@note WHERE id=@id`).run(f);
  broadcast('intakes', req.user.email);
  return db.prepare('SELECT * FROM intakes WHERE id = ?').get(cur.id);
}));
router.delete('/intakes/:id', wrap((req) => {
  db.prepare('DELETE FROM intakes WHERE id = ?').run(Number(req.params.id));
  broadcast('intakes', req.user.email);
  return { ok: true };
}));

// --- croissance : poids / taille (IMC calculé côté client)
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function growthFields(b) {
  memberExists(b.member_id);
  const day = b.measured_on || new Date().toLocaleDateString('sv-SE');
  if (!DATE_RE.test(day)) bad('Date invalide');
  if (day > new Date(Date.now() + 864e5).toLocaleDateString('sv-SE')) bad('La date est dans le futur');
  const w = num(b.weight_kg); const h = num(b.height_cm);
  if (w == null && h == null) bad('Indique au moins le poids ou la taille');
  if (w != null && !(w > 0.5 && w < 300)) bad('Poids invalide (kg)');
  if (h != null && !(h > 30 && h < 250)) bad('Taille invalide (cm)');
  return {
    member_id: Number(b.member_id), measured_on: day,
    weight_kg: w == null ? null : Math.round(w * 100) / 100,
    height_cm: h == null ? null : Math.round(h * 10) / 10,
    note: str(b.note),
  };
}
/** Le poids le plus récent du suivi devient le poids du membre (pré-remplissage des pipettes dose-poids). */
function syncMemberWeight(memberId) {
  const last = db.prepare('SELECT weight_kg FROM growth WHERE member_id = ? AND weight_kg IS NOT NULL ORDER BY measured_on DESC, id DESC LIMIT 1').get(memberId);
  if (last) db.prepare('UPDATE members SET weight_kg = ? WHERE id = ?').run(Math.round(last.weight_kg * 10) / 10, memberId);
}
router.post('/growth', wrap((req) => {
  const f = { ...growthFields(req.body || {}), created_by: req.user.email };
  const r = db.prepare(`INSERT INTO growth (member_id, measured_on, weight_kg, height_cm, note, created_by)
    VALUES (@member_id,@measured_on,@weight_kg,@height_cm,@note,@created_by)`).run(f);
  syncMemberWeight(f.member_id);
  broadcast('growth', req.user.email);
  return db.prepare('SELECT * FROM growth WHERE id = ?').get(r.lastInsertRowid);
}));
router.put('/growth/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM growth WHERE id = ?').get(Number(req.params.id)) || bad('Mesure introuvable');
  const f = { ...growthFields({ ...cur, ...req.body }), id: cur.id };
  db.prepare('UPDATE growth SET member_id=@member_id, measured_on=@measured_on, weight_kg=@weight_kg, height_cm=@height_cm, note=@note WHERE id=@id').run(f);
  syncMemberWeight(f.member_id);
  broadcast('growth', req.user.email);
  return db.prepare('SELECT * FROM growth WHERE id = ?').get(cur.id);
}));
router.delete('/growth/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM growth WHERE id = ?').get(Number(req.params.id));
  db.prepare('DELETE FROM growth WHERE id = ?').run(Number(req.params.id));
  if (cur) syncMemberWeight(cur.member_id);
  broadcast('growth', req.user.email);
  return { ok: true };
}));

// --- export (sauvegarde / pour le médecin)
const stamp = () => new Date().toLocaleDateString('sv-SE');
router.get('/export.json', (req, res) => {
  res.set('Content-Disposition', `attachment; filename="sante-export-${stamp()}.json"`);
  res.json({
    exportedAt: nowIso(),
    members: db.prepare('SELECT id, name, avatar, color, birthdate, weight_kg FROM members').all(),
    medications: db.prepare('SELECT * FROM medications').all(),
    temperatures: db.prepare('SELECT * FROM temperatures ORDER BY taken_at').all(),
    intakes: db.prepare('SELECT * FROM intakes ORDER BY taken_at').all(),
    growth: db.prepare('SELECT * FROM growth ORDER BY member_id, measured_on').all(),
  });
});
router.get('/export.csv', (req, res) => {
  const memberId = req.query.member ? Number(req.query.member) : null;
  const rows = db.prepare(`
    SELECT t.taken_at AS date, m.id AS mid, m.name AS membre, 'température' AS type,
           replace(printf('%.1f', t.value), '.', ',') || ' °C' AS valeur, COALESCE(t.method,'') AS methode, COALESCE(t.note,'') AS note, t.created_by AS par
      FROM temperatures t JOIN members m ON m.id = t.member_id
    UNION ALL
    SELECT i.taken_at, m.id, m.name, 'médicament', md.name || COALESCE(' ' || replace(i.dose, '.', ',') || ' ' || COALESCE(i.unit,''), ''), '', COALESCE(i.note,''), i.created_by
      FROM intakes i JOIN members m ON m.id = i.member_id JOIN medications md ON md.id = i.medication_id
    ORDER BY 1`).all().filter((r) => memberId == null || r.mid === memberId);
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const local = (iso) => new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
  const csv = '﻿date;membre;type;valeur;méthode;note;par\n'
    + rows.map((r) => [local(r.date), r.membre, r.type, r.valeur, r.methode, r.note, r.par].map(q).join(';')).join('\n');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="sante-export-${stamp()}.csv"`);
  res.send(csv);
});

// ---------------------------------------------------------------- calculs partagés
/** Statut des médicaments pris récemment par un membre : dernière prise, prochaine prise possible. */
function medStatus(memberId, withinH = 36, now = Date.now()) {
  const rows = db.prepare(`SELECT i.medication_id, MAX(i.taken_at) AS last, COUNT(*) AS n, m.name, m.color, m.min_interval_h
      FROM intakes i JOIN medications m ON m.id = i.medication_id
      WHERE i.member_id = ? AND i.taken_at >= ? GROUP BY i.medication_id ORDER BY last DESC`)
    .all(memberId, new Date(now - withinH * H).toISOString());
  return rows.map((r) => {
    const last = new Date(r.last).getTime();
    const next = r.min_interval_h ? last + r.min_interval_h * H : null;
    return { medication_id: r.medication_id, name: r.name, color: r.color, last: r.last, next: next ? new Date(next).toISOString() : null, ready: !next || next <= now };
  });
}

/** Ce qu'affiche la tablette : uniquement les membres avec une saisie dans les dernières 24 h. */
function displaySummary(force = false) {
  if (!force && !healthSettings().show_on_display) return [];
  const since = new Date(Date.now() - 24 * H).toISOString();
  const members = db.prepare('SELECT id, name, avatar, color FROM members ORDER BY position, id').all();
  const out = [];
  for (const m of members) {
    const t = db.prepare('SELECT value, taken_at FROM temperatures WHERE member_id = ? AND taken_at >= ? ORDER BY taken_at DESC LIMIT 1').get(m.id, since);
    const meds = medStatus(m.id, 24).filter((s) => s.next); // seulement ceux avec un intervalle à respecter
    if (!t && !meds.length) continue;
    out.push({ ...m, temp: t ? t.value : null, temp_at: t ? t.taken_at : null, meds });
  }
  return out;
}

// ---------------------------------------------------------------- notifications
const hm = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fr = (v) => String(v).replace('.', ',');
function inNight(date) {
  const s = getSetting('night_start', '21:30');
  const e = getSetting('night_end', '06:30');
  if (!s || !e) return false;
  const n = date.toTimeString().slice(0, 5);
  return s > e ? (n >= s || n < e) : (n >= s && n < e);
}
function once(key) {
  return db.prepare('INSERT OR IGNORE INTO notification_log(key) VALUES (?)').run(key).changes === 1;
}
// les heures calmes, l'activation et les personnes suivies sont réglées par compte (module notify)
const notifyAll = (type, payload, memberId, now) => notify.send(type, 'parents', payload, { member_ids: [memberId], now });

async function tick(now = new Date()) {
  const s = healthSettings();
  const t = now.getTime();
  const WINDOW = 3 * 60000; // rattrapage après un redémarrage
  const members = db.prepare('SELECT id, name, avatar FROM members').all();

  for (const m of members) {
    // 1) « Paracétamol à nouveau possible »
    {
      for (const st of medStatus(m.id, 48, t)) {
        if (!st.next) continue;
        const due = new Date(st.next).getTime();
        if (t < due || t > due + WINDOW) continue;
        if (!once(`health|dose|${m.id}|${st.medication_id}|${st.last}`)) continue;
        await notifyAll('next_dose', {
          title: `💊 ${m.avatar} ${m.name} — ${st.name} possible`,
          body: `Dernière prise à ${hm(st.last)}. Seulement si nécessaire.`,
          tag: `health-dose-${m.id}-${st.medication_id}`,
          url: `/#/sante?m=${m.id}`,
        }, m.id, now);
      }
    }
    // 2) reprendre la température si la dernière mesure (≥ 38 °C) date de N heures
    if (s.temp_reminder_h > 0) {
      const last = db.prepare('SELECT * FROM temperatures WHERE member_id = ? ORDER BY taken_at DESC LIMIT 1').get(m.id);
      if (!last || last.value < 38) continue;
      const due = new Date(last.taken_at).getTime() + s.temp_reminder_h * H;
      if (t < due || t > due + WINDOW) continue;
      if (!once(`health|temp|${last.id}`)) continue;
      await notifyAll('temp_reminder', {
        title: `🌡️ Reprendre la température de ${m.name}`,
        body: `Dernière mesure : ${fr(last.value.toFixed(1))} °C à ${hm(last.taken_at)}.`,
        tag: `health-temp-${m.id}`,
        url: `/#/sante?m=${m.id}`,
      }, m.id, now);
    }
  }
}

function startHealthScheduler() {
  const loop = () => tick().catch((e) => console.error('[santé] tick', e.message));
  setTimeout(() => { loop(); setInterval(loop, 60000).unref(); }, (60 - new Date().getSeconds()) * 1000 + 1500).unref();
}

module.exports = { router, broadcast, syncMemberWeight, displaySummary, medStatus, healthSettings, tick, startHealthScheduler, BadRequest };
