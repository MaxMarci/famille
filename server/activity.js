'use strict';
/*
 * Module Activité — pas, séance de sport du jour, consommation d'alcool, temps passé dehors.
 *
 *  - API REST sous /api/activity (session parent)
 *  - réception automatique des pas : POST /hook/pas/<jeton>  (un jeton par membre)
 *      Health Connect → Life Dashboard Companion / Home Assistant / Tasker / HTTP Shortcuts / Raccourcis iOS
 *  - temps dehors : sorties ajoutées pour plusieurs membres à la fois, sondage quotidien envoyé aux parents
 *  - rappels : « séance / conso du jour ? » le soir, objectif de pas atteint, bilan du dimanche
 *
 * Unité d'alcool = verre standard = 10 g d'alcool pur (repères Santé publique France :
 * 2 verres par jour maximum, 10 par semaine maximum, et des jours sans).
 */
const crypto = require('crypto');
const express = require('express');
const { db, getSetting, setSetting } = require('./db');
const push = require('./push');
const { toKey, addDays, mondayOf } = require('./recurrence');

db.exec(`
CREATE TABLE IF NOT EXISTS activity_profiles (
  member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  steps_on INTEGER NOT NULL DEFAULT 0,
  steps_goal INTEGER NOT NULL DEFAULT 8000,
  sport_on INTEGER NOT NULL DEFAULT 0,
  sport_goal_week INTEGER NOT NULL DEFAULT 3,
  alcohol_on INTEGER NOT NULL DEFAULT 0,
  alcohol_day_max REAL NOT NULL DEFAULT 2,
  alcohol_week_max REAL NOT NULL DEFAULT 10,
  alcohol_private INTEGER NOT NULL DEFAULT 0,
  remind_time TEXT,                 -- HH:MM « séance / conso du jour ? », NULL = pas de rappel
  notify_goal INTEGER NOT NULL DEFAULT 1,
  weekly_recap INTEGER NOT NULL DEFAULT 1,
  hook_token TEXT UNIQUE,
  hook_last_at TEXT,
  hook_last_info TEXT
);
CREATE TABLE IF NOT EXISTS activity_steps (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  steps INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',   -- manual | auto
  app TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (member_id, day)
);
CREATE TABLE IF NOT EXISTS activity_step_records (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  rec_key TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (member_id, rec_key)
);
CREATE TABLE IF NOT EXISTS activity_sport (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  kind TEXT,
  minutes INTEGER,
  note TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (member_id, day)
);
CREATE TABLE IF NOT EXISTS activity_alcohol (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  units REAL NOT NULL,                     -- 0 = jour sans (saisi)
  drinks TEXT NOT NULL DEFAULT '[]',       -- [{label, units}]
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (member_id, day)
);
CREATE TABLE IF NOT EXISTS activity_outdoor (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch TEXT NOT NULL,                     -- même sortie notée pour plusieurs membres
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  minutes INTEGER NOT NULL,                -- 0 = pas sorti (répondu)
  kind TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS activity_outdoor_day ON activity_outdoor(member_id, day);
`);
{
  const cols = db.prepare('PRAGMA table_info(activity_profiles)').all().map((c) => c.name);
  if (!cols.includes('outdoor_on')) db.exec('ALTER TABLE activity_profiles ADD COLUMN outdoor_on INTEGER NOT NULL DEFAULT 1');
  if (!cols.includes('outdoor_goal')) db.exec('ALTER TABLE activity_profiles ADD COLUMN outdoor_goal INTEGER NOT NULL DEFAULT 60'); // minutes par jour
}

const SPORT_KINDS = [
  ['course', '🏃', 'Course'], ['marche', '🚶', 'Marche'], ['velo', '🚴', 'Vélo'], ['muscu', '🏋️', 'Muscu'],
  ['yoga', '🧘', 'Yoga / étirements'], ['natation', '🏊', 'Natation'], ['collectif', '⚽', 'Sport collectif'],
  ['combat', '🥋', 'Judo / combat'], ['danse', '💃', 'Danse'], ['rando', '🥾', 'Rando'], ['autre', '💪', 'Autre'],
];
const KIND_IDS = new Set(SPORT_KINDS.map((k) => k[0]));

const OUTDOOR_KINDS = [
  ['parc', '🛝', 'Parc / jeux'], ['balade', '🌳', 'Balade'], ['jardin', '🌻', 'Jardin'], ['velo', '🚲', 'Vélo'],
  ['trajet', '🎒', 'Trajet'], ['ecole', '🏫', 'École'], ['sport', '⚽', 'Sport'], ['autre', '☀️', 'Autre'],
];
const OUTDOOR_IDS = new Set(OUTDOOR_KINDS.map((k) => k[0]));
const DAY_MIN = 1440;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
class BadRequest extends Error {}
const bad = (m) => { throw new BadRequest(m); };
const nowIso = () => new Date().toISOString();

const wrap = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (!res.headersSent) res.json(out);
  } catch (e) {
    if (e instanceof BadRequest) return res.status(400).json({ error: e.message });
    console.error('[activité]', e);
    res.status(500).json({ error: e.message || 'Erreur serveur' });
  }
};

// ---------------------------------------------------------------- profils
const member = (id) => db.prepare('SELECT * FROM members WHERE id = ?').get(Number(id));
const newToken = () => crypto.randomBytes(18).toString('base64url');

function profile(memberId) {
  let p = db.prepare('SELECT * FROM activity_profiles WHERE member_id = ?').get(memberId);
  if (!p) {
    const m = member(memberId);
    if (!m) bad('Membre inconnu');
    const adult = m.role === 'parent';
    db.prepare(`INSERT INTO activity_profiles(member_id, steps_on, sport_on, alcohol_on, remind_time, hook_token)
                VALUES (?,?,?,?,?,?)`).run(memberId, adult ? 1 : 0, adult ? 1 : 0, adult ? 1 : 0, adult ? '21:30' : null, newToken());
    p = db.prepare('SELECT * FROM activity_profiles WHERE member_id = ?').get(memberId);
  }
  return p;
}

/** L'alcool d'un membre en suivi privé n'est visible que par lui-même. */
function canSeeAlcohol(user, p) {
  return !p.alcohol_private || (user && user.member_id === p.member_id);
}
function day(v) {
  const d = v || toKey(new Date());
  if (!DAY_RE.test(d)) bad('Date invalide');
  if (d > addDays(toKey(new Date()), 1)) bad('La date est dans le futur');
  return d;
}

// ---------------------------------------------------------------- pas
/** Recalcule le total d'un jour à partir des enregistrements bruts (sauf saisie manuelle). */
function recomputeFromRecords(memberId, d, app) {
  const cur = db.prepare('SELECT * FROM activity_steps WHERE member_id = ? AND day = ?').get(memberId, d);
  if (cur && cur.source === 'manual') return cur;
  const sum = db.prepare('SELECT SUM(count) AS s, COUNT(*) AS n FROM activity_step_records WHERE member_id = ? AND day = ?').get(memberId, d);
  if (!sum.n) return cur;
  return setSteps(memberId, d, sum.s, 'auto', app);
}

function setSteps(memberId, d, steps, source, app = null) {
  const cur = db.prepare('SELECT * FROM activity_steps WHERE member_id = ? AND day = ?').get(memberId, d);
  if (source === 'auto' && cur && cur.source === 'manual') return cur;   // une saisie à la main n'est jamais écrasée
  db.prepare(`INSERT INTO activity_steps(member_id, day, steps, source, app, updated_at) VALUES (?,?,?,?,?,?)
              ON CONFLICT(member_id, day) DO UPDATE SET steps = excluded.steps, source = excluded.source,
              app = excluded.app, updated_at = excluded.updated_at`)
    .run(memberId, d, Math.max(0, Math.round(steps)), source, app, nowIso());
  return db.prepare('SELECT * FROM activity_steps WHERE member_id = ? AND day = ?').get(memberId, d);
}

const localDay = (iso) => {
  const t = new Date(iso);
  return Number.isNaN(t.getTime()) ? null : toKey(t);
};
const intOf = (v) => {
  const n = Number(typeof v === 'string' ? v.replace(/[\s ]/g, '').replace(',', '.') : v);
  return Number.isFinite(n) && n >= 0 && n < 500000 ? Math.round(n) : null;
};

/**
 * Lit n'importe quel format raisonnable et renvoie
 *   { totals: [{day, steps}], records: [{key, day, count}], app }
 * Formats reconnus :
 *   1234 (texte brut)                                  → total d'aujourd'hui
 *   {"steps": 1234} / {"value": "1234"} / {"state": …} → total d'aujourd'hui (Home Assistant, Tasker…)
 *   {"steps": 1234, "date": "2026-11-23"}              → total de ce jour
 *   [{"date": …, "steps": …}] / {"days": [...]}        → plusieurs jours
 *   Life Dashboard Companion : {"daily_totals": [{date, steps}], "steps": [{count, start_time, uuid}]}
 *   Health Connect brut : [{"count": 120, "startTime": "…", "id": "…"}]
 */
function parsePayload(body) {
  const out = { totals: [], records: [], app: null };
  if (body == null || body === '') return out;
  if (typeof body === 'number' || typeof body === 'string') {
    const n = intOf(String(body).trim());
    if (n != null) out.totals.push({ day: toKey(new Date()), steps: n });
    return out;
  }
  out.app = typeof body.source === 'string' ? body.source.slice(0, 40) : (typeof body.app === 'string' ? body.app.slice(0, 40) : null);

  const totalOf = (o) => {
    if (!o || typeof o !== 'object') return null;
    const n = intOf(o.steps ?? o.total ?? o.value ?? o.state ?? o.count);
    if (n == null) return null;
    const dRaw = o.date || o.day || o.local_date;
    const d = dRaw ? String(dRaw).slice(0, 10) : (o.time || o.timestamp ? localDay(o.time || o.timestamp) : toKey(new Date()));
    return DAY_RE.test(d || '') ? { day: d, steps: n } : null;
  };
  const recordOf = (o, i) => {
    if (!o || typeof o !== 'object') return null;
    const n = intOf(o.count ?? o.steps ?? o.value);
    const start = o.start_time || o.startTime || o.start || o.time || o.timestamp;
    if (n == null || !start) return null;
    const d = localDay(start);
    if (!d) return null;
    const key = String(o.uuid || o.id || o.metadata?.id || `${start}|${o.end_time || o.endTime || ''}|${o.source || o.dataOrigin || ''}|${i}`).slice(0, 200);
    return { key, day: d, count: n };
  };

  const arr = Array.isArray(body) ? body : null;
  const totalsArr = body.daily_totals || body.days || body.totals || (arr && arr.every((o) => o && (o.date || o.day)) ? arr : null);
  if (Array.isArray(totalsArr)) {
    for (const o of totalsArr) { const t = totalOf(o); if (t) out.totals.push(t); }
  }
  if (!out.totals.length) {
    const recs = Array.isArray(body.steps) ? body.steps : (Array.isArray(body.records) ? body.records : arr);
    if (Array.isArray(recs)) {
      recs.forEach((o, i) => { const r = recordOf(o, i); if (r) out.records.push(r); });
    } else if (!arr) {
      const t = totalOf(body.data && typeof body.data === 'object' ? body.data : body);
      if (t) out.totals.push(t);
    }
  }
  // on ne garde que les 60 derniers jours (rattrapage d'historique)
  const min = addDays(toKey(new Date()), -60);
  const max = addDays(toKey(new Date()), 1);
  out.totals = out.totals.filter((t) => t.day >= min && t.day <= max);
  out.records = out.records.filter((r) => r.day >= min && r.day <= max);
  return out;
}

function ingest(memberId, body) {
  const p = parsePayload(body);
  const touched = new Map();
  const tx = db.transaction(() => {
    for (const t of p.totals) touched.set(t.day, setSteps(memberId, t.day, t.steps, 'auto', p.app));
    if (p.records.length) {
      const ins = db.prepare(`INSERT INTO activity_step_records(member_id, rec_key, day, count) VALUES (?,?,?,?)
                              ON CONFLICT(member_id, rec_key) DO UPDATE SET day = excluded.day, count = excluded.count`);
      const days = new Set();
      for (const r of p.records) { ins.run(memberId, r.key, r.day, r.count); days.add(r.day); }
      for (const d of days) touched.set(d, recomputeFromRecords(memberId, d, p.app));
    }
    db.prepare('DELETE FROM activity_step_records WHERE member_id = ? AND day < ?').run(memberId, addDays(toKey(new Date()), -62));
  });
  tx();
  const days = [...touched.values()].filter(Boolean).map((r) => ({ day: r.day, steps: r.steps, source: r.source }));
  db.prepare('UPDATE activity_profiles SET hook_last_at = ?, hook_last_info = ? WHERE member_id = ?')
    .run(nowIso(), JSON.stringify({ app: p.app, days: days.length, ok: days.length > 0 }), memberId);
  return days;
}

// ---------------------------------------------------------------- temps dehors
const outdoorMembers = () => db.prepare('SELECT * FROM members ORDER BY position, id').all().filter((m) => profile(m.id).outdoor_on);
const outdoorNoted = (memberId, d) => !!db.prepare('SELECT 1 FROM activity_outdoor WHERE member_id = ? AND day = ? LIMIT 1').get(memberId, d);
/** Membres suivis sans aucune réponse ce jour-là. */
const outdoorMissing = (d) => outdoorMembers().filter((m) => !outdoorNoted(m.id, d));
const outdoorPollTime = () => getSetting('outdoor_poll_time', '19:30');

function outdoorMinutes(v) {
  const n = v === '' || v == null ? NaN : Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0 || n > DAY_MIN) bad('Durée invalide');
  return n;
}
/** Ajoute une sortie (durées additionnées dans la journée). 0 minute = « pas sorti », seulement si rien n'est noté. */
const addOutdoor = db.transaction((memberIds, d, minutes, kind, by) => {
  const batch = crypto.randomBytes(8).toString('hex');
  for (const id of memberIds) {
    if (minutes === 0) {
      if (outdoorNoted(id, d)) continue;
    } else {
      const sum = db.prepare('SELECT SUM(minutes) AS s FROM activity_outdoor WHERE member_id = ? AND day = ?').get(id, d).s || 0;
      if (sum + minutes > DAY_MIN) bad(`Plus de 24 h dehors dans la journée pour ${member(id).name}`);
      db.prepare('DELETE FROM activity_outdoor WHERE member_id = ? AND day = ? AND minutes = 0').run(id, d);
    }
    db.prepare('INSERT INTO activity_outdoor(batch, member_id, day, minutes, kind, created_by, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(batch, id, d, minutes, kind, by, nowIso());
  }
});
/** Réponses au sondage : ne touche jamais un membre déjà noté (l'autre parent a pu répondre avant). Renvoie les noms ignorés. */
const answerPoll = db.transaction((d, answers, by) => {
  const skipped = [];
  for (const a of answers) {
    const m = member(a.member_id) || bad('Membre inconnu');
    const minutes = outdoorMinutes(a.minutes);
    if (outdoorNoted(m.id, d)) skipped.push(m.name);
    else addOutdoor([m.id], d, minutes, null, by);
  }
  return skipped;
});

// ---------------------------------------------------------------- état
function stateFor(user, nDays = 35) {
  const since = addDays(toKey(new Date()), -Math.min(Math.max(nDays, 7), 400));
  const members = db.prepare('SELECT * FROM members ORDER BY position, id').all();
  const profiles = members.map((m) => {
    const p = profile(m.id);
    const info = p.hook_last_info ? JSON.parse(p.hook_last_info) : null;
    return { ...p, hook_last_info: info, can_hide_alcohol: user.member_id === m.id, alcohol_hidden: !canSeeAlcohol(user, p) };
  });
  const hidden = new Set(profiles.filter((p) => p.alcohol_hidden).map((p) => p.member_id));
  return {
    today: toKey(new Date()),
    me: user.member_id || null,
    kinds: SPORT_KINDS.map(([id, icon, label]) => ({ id, icon, label })),
    profiles,
    outdoor_kinds: OUTDOOR_KINDS.map(([id, icon, label]) => ({ id, icon, label })),
    outdoor_poll_time: outdoorPollTime(),
    outdoor: db.prepare('SELECT id, batch, member_id, day, minutes, kind FROM activity_outdoor WHERE day >= ? ORDER BY day, id').all(since),
    steps: db.prepare('SELECT member_id, day, steps, source, app, updated_at FROM activity_steps WHERE day >= ? ORDER BY day').all(since),
    sport: db.prepare('SELECT * FROM activity_sport WHERE day >= ? ORDER BY day').all(since),
    alcohol: db.prepare('SELECT * FROM activity_alcohol WHERE day >= ? ORDER BY day').all(since)
      .filter((a) => !hidden.has(a.member_id))
      .map((a) => ({ ...a, drinks: JSON.parse(a.drinks || '[]') })),
  };
}

// ---------------------------------------------------------------- routes (session)
let broadcast = () => {};
const router = express.Router();

router.get('/state', wrap((req) => stateFor(req.user, parseInt(req.query.days || '35', 10) || 35)));

router.put('/steps', wrap((req) => {
  const b = req.body || {};
  const m = member(b.member_id) || bad('Membre inconnu');
  const d = day(b.day);
  if (b.steps == null || b.steps === '') {
    // effacer la saisie manuelle : on revient aux valeurs automatiques s'il y en a
    db.prepare('DELETE FROM activity_steps WHERE member_id = ? AND day = ?').run(m.id, d);
    recomputeFromRecords(m.id, d, null);
  } else {
    const n = intOf(b.steps);
    if (n == null) bad('Nombre de pas invalide');
    setSteps(m.id, d, n, 'manual');
  }
  broadcast('activity', req.user.email);
  return stateFor(req.user);
}));

router.put('/sport', wrap((req) => {
  const b = req.body || {};
  const m = member(b.member_id) || bad('Membre inconnu');
  const d = day(b.day);
  if (b.done === false) {
    db.prepare('DELETE FROM activity_sport WHERE member_id = ? AND day = ?').run(m.id, d);
  } else {
    const kind = b.kind && KIND_IDS.has(b.kind) ? b.kind : null;
    const minutes = b.minutes ? Math.min(600, Math.max(1, Math.round(Number(b.minutes)) || 0)) || null : null;
    const note = b.note ? String(b.note).trim().slice(0, 200) || null : null;
    db.prepare(`INSERT INTO activity_sport(member_id, day, kind, minutes, note, updated_by, updated_at) VALUES (?,?,?,?,?,?,?)
                ON CONFLICT(member_id, day) DO UPDATE SET kind = excluded.kind, minutes = excluded.minutes, note = excluded.note,
                updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(m.id, d, kind, minutes, note, req.user.email, nowIso());
  }
  broadcast('activity', req.user.email);
  return stateFor(req.user);
}));

router.put('/alcohol', wrap((req) => {
  const b = req.body || {};
  const m = member(b.member_id) || bad('Membre inconnu');
  if (m.role !== 'parent') bad('Suivi réservé aux adultes');
  const p = profile(m.id);
  if (!canSeeAlcohol(req.user, p)) bad('Suivi privé');
  const d = day(b.day);
  if (b.units == null) {
    db.prepare('DELETE FROM activity_alcohol WHERE member_id = ? AND day = ?').run(m.id, d);
  } else {
    const drinks = (Array.isArray(b.drinks) ? b.drinks : []).slice(0, 40).map((x) => ({
      label: String(x.label || '').slice(0, 40), units: Math.round(Math.min(10, Math.max(0, Number(x.units) || 0)) * 10) / 10,
    })).filter((x) => x.units > 0);
    const units = drinks.length ? drinks.reduce((s, x) => s + x.units, 0) : Number(b.units);
    if (!Number.isFinite(units) || units < 0 || units > 60) bad('Nombre d\'unités invalide');
    db.prepare(`INSERT INTO activity_alcohol(member_id, day, units, drinks, updated_by, updated_at) VALUES (?,?,?,?,?,?)
                ON CONFLICT(member_id, day) DO UPDATE SET units = excluded.units, drinks = excluded.drinks,
                updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
      .run(m.id, d, Math.round(units * 10) / 10, JSON.stringify(drinks), req.user.email, nowIso());
  }
  broadcast('activity', req.user.email);
  return stateFor(req.user);
}));

// Une sortie pour un ou plusieurs membres
router.post('/outdoor', wrap((req) => {
  const b = req.body || {};
  const ids = [...new Set((Array.isArray(b.member_ids) ? b.member_ids : []).map(Number))];
  if (!ids.length) bad('Choisissez au moins une personne');
  ids.forEach((id) => member(id) || bad('Membre inconnu'));
  addOutdoor(ids, day(b.day), outdoorMinutes(b.minutes), OUTDOOR_IDS.has(b.kind) ? b.kind : null, req.user.email);
  broadcast('activity', req.user.email);
  return stateFor(req.user);
}));

router.put('/outdoor/poll', wrap((req) => {
  const b = req.body || {};
  if (!Array.isArray(b.answers) || !b.answers.length) bad('Aucune réponse');
  const skipped = answerPoll(day(b.day), b.answers, req.user.email);
  broadcast('activity', req.user.email);
  return { ...stateFor(req.user), skipped };
}));

// ?all=1 : supprime la sortie pour tous ceux qui y étaient
router.delete('/outdoor/:id', wrap((req) => {
  const row = db.prepare('SELECT * FROM activity_outdoor WHERE id = ?').get(Number(req.params.id));
  if (row) {
    if (req.query.all === '1') db.prepare('DELETE FROM activity_outdoor WHERE batch = ?').run(row.batch);
    else db.prepare('DELETE FROM activity_outdoor WHERE id = ?').run(row.id);
    broadcast('activity', req.user.email);
  }
  return stateFor(req.user);
}));

router.put('/profiles/:id', wrap((req) => {
  const m = member(req.params.id) || bad('Membre inconnu');
  const p = profile(m.id);
  const b = req.body || {};
  const set = {};
  const flag = (k) => { if (k in b) set[k] = b[k] ? 1 : 0; };
  ['steps_on', 'sport_on', 'outdoor_on', 'notify_goal', 'weekly_recap'].forEach(flag);
  if ('alcohol_on' in b) set.alcohol_on = b.alcohol_on && m.role === 'parent' ? 1 : 0;
  if ('alcohol_private' in b) {
    if (req.user.member_id !== m.id) bad('Seule la personne concernée peut changer la confidentialité');
    set.alcohol_private = b.alcohol_private ? 1 : 0;
  }
  if ('steps_goal' in b) set.steps_goal = Math.min(50000, Math.max(500, Math.round(Number(b.steps_goal)) || 8000));
  if ('outdoor_goal' in b) set.outdoor_goal = Math.min(720, Math.max(10, Math.round(Number(b.outdoor_goal)) || 60));
  // heure du sondage : commune à toute la famille
  const poll = 'outdoor_poll_time' in b ? b.outdoor_poll_time || null : undefined;
  if (poll && !TIME_RE.test(poll)) bad('Heure invalide');
  if ('sport_goal_week' in b) set.sport_goal_week = Math.min(7, Math.max(1, Math.round(Number(b.sport_goal_week)) || 3));
  if ('alcohol_day_max' in b) set.alcohol_day_max = Math.min(10, Math.max(0, Number(b.alcohol_day_max) || 0));
  if ('alcohol_week_max' in b) set.alcohol_week_max = Math.min(50, Math.max(0, Number(b.alcohol_week_max) || 0));
  if ('remind_time' in b) set.remind_time = b.remind_time ? (TIME_RE.test(b.remind_time) ? b.remind_time : bad('Heure invalide')) : null;
  if (p.alcohol_private && req.user.member_id !== m.id) {
    for (const k of ['alcohol_on', 'alcohol_day_max', 'alcohol_week_max']) delete set[k];
  }
  const keys = Object.keys(set);
  if (keys.length) {
    db.prepare(`UPDATE activity_profiles SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE member_id = ?`)
      .run(...keys.map((k) => set[k]), m.id);
  }
  if (poll !== undefined) setSetting('outdoor_poll_time', poll);
  broadcast('activity', req.user.email);
  return stateFor(req.user);
}));

router.post('/profiles/:id/token', wrap((req) => {
  const m = member(req.params.id) || bad('Membre inconnu');
  profile(m.id);
  db.prepare('UPDATE activity_profiles SET hook_token = ?, hook_last_at = NULL, hook_last_info = NULL WHERE member_id = ?').run(newToken(), m.id);
  return stateFor(req.user);
}));

// Bouton d'action d'une notification (« ✅ Séance faite », « 🚫 Rien bu »)
router.post('/quick', wrap((req) => {
  const b = req.body || {};
  // sondage « temps dehors » : même réponse pour tous ceux qui ne sont pas encore notés
  if (b.action === 'out-60' || b.action === 'out-none') {
    const d = day(b.day);
    answerPoll(d, outdoorMissing(d).map((m) => ({ member_id: m.id, minutes: b.action === 'out-60' ? 60 : 0 })), req.user.email);
    broadcast('activity', req.user.email);
    return { ok: true };
  }
  const m = member(b.member_id) || bad('Membre inconnu');
  const d = day(b.day);
  if (b.action === 'act-sport') b.action = 'sport';
  if (b.action === 'act-dry') b.action = 'no_alcohol';
  if (b.action === 'sport') {
    db.prepare(`INSERT INTO activity_sport(member_id, day, updated_by) VALUES (?,?,?) ON CONFLICT(member_id, day) DO NOTHING`)
      .run(m.id, d, req.user.email);
  } else if (b.action === 'no_alcohol') {
    db.prepare(`INSERT INTO activity_alcohol(member_id, day, units, updated_by) VALUES (?,?,0,?) ON CONFLICT(member_id, day) DO NOTHING`)
      .run(m.id, d, req.user.email);
  } else bad('Action inconnue');
  broadcast('activity', req.user.email);
  return { ok: true };
}));

// ---------------------------------------------------------------- webhook (sans session, jeton par membre)
const hook = express.Router();
hook.use(express.json({ limit: '2mb', type: ['application/json', 'application/*+json', 'text/json'] }));
hook.use(express.text({ limit: '64kb', type: ['text/plain', 'text/*'] }));
hook.use(express.urlencoded({ extended: false, limit: '64kb' }));

function memberByToken(req) {
  const t = req.params.token || (req.get('authorization') || '').replace(/^Bearer\s+/i, '') || req.get('x-token');
  if (!t || t.length < 16) return null;
  return db.prepare('SELECT * FROM activity_profiles WHERE hook_token = ?').get(t);
}
const hookHandler = (req, res) => {
  const p = memberByToken(req);
  if (!p) return res.status(404).json({ error: 'Jeton inconnu' });
  let body = req.body;
  if (body && typeof body === 'object' && !Array.isArray(body) && !Object.keys(body).length) body = null;
  if (body == null && req.query.steps != null) body = { steps: req.query.steps, date: req.query.date };
  const days = ingest(p.member_id, body);
  if (days.length) {
    broadcast('activity', 'hook');
    goalCheck(p.member_id).catch((e) => console.error('[activité] objectif', e.message));
  }
  res.json({ ok: days.length > 0, days, hint: days.length ? undefined : 'Aucun nombre de pas reconnu dans la requête' });
};
hook.post(['/pas/:token', '/steps/:token', '/pas', '/steps'], hookHandler);
hook.get(['/pas/:token', '/steps/:token'], (req, res) => {
  if (req.query.steps != null) return hookHandler(req, res);
  const p = memberByToken(req);
  if (!p) return res.status(404).json({ error: 'Jeton inconnu' });
  const m = member(p.member_id);
  res.json({ ok: true, member: m && m.name, message: 'Adresse valide : envoyer les pas en POST (JSON {"steps": 1234}).' });
});

// ---------------------------------------------------------------- notifications
function inNight(date) {
  const s = getSetting('night_start', '21:30');
  const e = getSetting('night_end', '06:30');
  if (!s || !e) return false;
  const n = date.toTimeString().slice(0, 5);
  return s > e ? (n >= s || n < e) : (n >= s && n < e);
}
const once = (key) => db.prepare('INSERT OR IGNORE INTO notification_log(key) VALUES (?)').run(key).changes === 1;
const emailsOf = (memberId) => db.prepare('SELECT email FROM users WHERE member_id = ?').all(memberId).map((u) => u.email);
const fmtInt = (n) => Math.round(n).toLocaleString('fr-FR').replace(/ /g, ' ');
const fmtMin = (n) => (n < 60 ? `${n} min` : `${Math.floor(n / 60)} h${n % 60 ? ` ${String(n % 60).padStart(2, '0')}` : ''}`);
const fmtU = (n) => String(Math.round(n * 10) / 10).replace('.', ',');

const notifier = require('./notify');
const sendToMember = (type, memberId, payload, now) => notifier.send(type, emailsOf(memberId), payload, { now });

async function goalCheck(memberId, now = new Date()) {
  const p = profile(memberId);
  if (!p.steps_on || !p.notify_goal) return;
  const d = toKey(now);
  const row = db.prepare('SELECT steps FROM activity_steps WHERE member_id = ? AND day = ?').get(memberId, d);
  if (!row || row.steps < p.steps_goal || inNight(now)) return;
  if (!once(`activity|goal|${memberId}|${d}`)) return;
  await sendToMember('activity_goal', memberId, {
    title: `🎉 Objectif atteint : ${fmtInt(row.steps)} pas`,
    body: `Bravo ! ${fmtInt(p.steps_goal)} pas aujourd'hui.`,
    tag: `activity-goal-${memberId}`,
    url: '/#/activite',
  }, now);
}

function weekStats(memberId, monday) {
  const sunday = addDays(monday, 6);
  const steps = db.prepare('SELECT SUM(steps) AS s, COUNT(*) AS n FROM activity_steps WHERE member_id = ? AND day BETWEEN ? AND ?').get(memberId, monday, sunday);
  const sport = db.prepare('SELECT COUNT(*) AS n FROM activity_sport WHERE member_id = ? AND day BETWEEN ? AND ?').get(memberId, monday, sunday);
  const alc = db.prepare(`SELECT SUM(units) AS u, SUM(CASE WHEN units = 0 THEN 1 ELSE 0 END) AS dry, COUNT(*) AS n
                          FROM activity_alcohol WHERE member_id = ? AND day BETWEEN ? AND ?`).get(memberId, monday, sunday);
  const outdoor = db.prepare('SELECT SUM(minutes) AS s FROM activity_outdoor WHERE member_id = ? AND day BETWEEN ? AND ?').get(memberId, monday, sunday).s || 0;
  return { outdoor, steps: steps.s || 0, stepDays: steps.n, sport: sport.n, units: alc.u || 0, dry: (alc.dry || 0) + (7 - alc.n), alcDays: alc.n };
}

/** Sondage quotidien : envoyé aux parents tant qu'un membre suivi n'a rien de noté aujourd'hui. */
async function outdoorPoll(now) {
  const time = outdoorPollTime();
  if (!time) return;
  const [h, mi] = time.split(':').map(Number);
  const late = now.getHours() * 60 + now.getMinutes() - (h * 60 + mi);
  if (late < 0 || late > 3) return;
  const d = toKey(now);
  const missing = outdoorMissing(d);
  if (!missing.length || !once(`activity|outdoor|${d}`)) return;
  await notifier.send('outdoor_poll', 'parents', {
    title: '🌳 Combien de temps dehors aujourd\'hui ?',
    body: `À noter : ${missing.map((m) => m.name).join(', ')}`,
    tag: 'activity-outdoor',
    url: `/#/activite?sondage=${d}`,
    actions: [{ action: 'out-60', title: missing.length > 1 ? '🌳 1 h pour tous' : '🌳 1 h' }, { action: 'out-none', title: '🏠 Pas sortis' }],
    activity: { day: d },
  }, { now });
}

async function tick(now = new Date()) {
  await outdoorPoll(now).catch((e) => console.error('[activité] sondage', e.message));
  const d = toKey(now);
  const hm = now.toTimeString().slice(0, 5);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const profiles = db.prepare('SELECT p.*, m.name, m.avatar FROM activity_profiles p JOIN members m ON m.id = p.member_id').all();
  for (const p of profiles) {
    if (!emailsOf(p.member_id).length) continue;
    // 1) rappel du soir : séance / conso du jour pas encore notées
    if (p.remind_time && (p.sport_on || p.alcohol_on)) {
      const [h, mi] = p.remind_time.split(':').map(Number);
      const trig = h * 60 + mi;
      if (nowMin >= trig && nowMin <= trig + 3) {
        const noSport = p.sport_on && !db.prepare('SELECT 1 FROM activity_sport WHERE member_id = ? AND day = ?').get(p.member_id, d);
        const noAlc = p.alcohol_on && !db.prepare('SELECT 1 FROM activity_alcohol WHERE member_id = ? AND day = ?').get(p.member_id, d);
        if ((noSport || noAlc) && once(`activity|remind|${p.member_id}|${d}`)) {
          const actions = [];
          if (noSport) actions.push({ action: 'act-sport', title: '✅ Séance faite' });
          if (noAlc) actions.push({ action: 'act-dry', title: '🚫 Rien bu' });
          await sendToMember('activity_remind', p.member_id, {
            title: noSport && noAlc ? '💪 Séance et conso du jour ?' : noSport ? '💪 Séance de sport aujourd\'hui ?' : '🍷 Conso du jour ?',
            body: 'Un geste pour noter ta journée.',
            tag: `activity-remind-${p.member_id}`,
            url: '/#/activite',
            actions,
            activity: { member_id: p.member_id, day: d },
          }, now);
        }
      }
    }
    // 2) bilan du dimanche soir (20:00)
    if (p.weekly_recap && now.getDay() === 0 && hm >= '20:00' && hm <= '20:03' && once(`activity|recap|${p.member_id}|${d}`)) {
      const w = weekStats(p.member_id, mondayOf(d));
      const parts = [];
      if (p.steps_on && w.stepDays) parts.push(`👣 ${fmtInt(w.steps)} pas (${fmtInt(w.steps / 7)}/jour)`);
      if (p.sport_on) parts.push(`💪 ${w.sport} séance${w.sport > 1 ? 's' : ''} / ${p.sport_goal_week}`);
      if (p.outdoor_on && w.outdoor) parts.push(`🌳 ${fmtMin(w.outdoor)} dehors`);
      if (p.alcohol_on && w.alcDays) parts.push(`🍷 ${fmtU(w.units)} unité${w.units >= 2 ? 's' : ''}, ${w.dry} jour${w.dry > 1 ? 's' : ''} sans`);
      if (parts.length) {
        await sendToMember('activity_recap', p.member_id, { title: `📊 Ta semaine, ${p.name}`, body: parts.join('\n'), tag: `activity-recap-${p.member_id}`, url: '/#/activite' }, now);
      }
    }
  }
}

function startActivityScheduler() {
  const loop = () => tick().catch((e) => console.error('[activité] tick', e.message));
  setTimeout(() => { loop(); setInterval(loop, 60000).unref(); }, (60 - new Date().getSeconds()) * 1000 + 2500).unref();
}

/** Brancher la diffusion temps réel (SSE) du module Santé. */
function setBroadcast(fn) { broadcast = fn; }

module.exports = {
  router, hook, setBroadcast, parsePayload, ingest, stateFor, profile, tick, goalCheck, weekStats,
  startActivityScheduler, SPORT_KINDS, BadRequest,
};
