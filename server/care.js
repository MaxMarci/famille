'use strict';
/*
 * Santé — 💊 traitements au long cours et 🌸 suivi du cycle
 *
 * Traitements : un traitement = un membre, une ou plusieurs heures de prise, certains jours ou tous les jours,
 *   une date de début et éventuellement de fin. Chaque prise est cochée « prise » / « passée » / « reportée ».
 *   Rappels push à l'heure (avec bouton « ✅ Pris » dans la notification), relance si rien n'est coché,
 *   alerte de stock (tâche « pharmacie » créée dans le Kanban) et d'ordonnance bientôt expirée.
 *
 * Cycle : jours de règles (intensité), symptômes, bilan du soir (énergie, moral, alimentation, sommeil, stress, douleurs)
 *   rappelé par notification à la personne concernée, prévision du prochain cycle en probabilités par jour (cycle-forecast.js),
 *   notifications discrètes à la personne concernée seulement, option « privé » (visible par elle seule)
 *   et mise en avant des plats riches en fer dans le module Repas pendant les règles.
 *   Prévisions indicatives : ce n'est pas un moyen de contraception.
 */
const express = require('express');
const { db } = require('./db');
const push = require('./push');
const { toKey, addDays, daysBetween, pad } = require('./recurrence');
const fc = require('./cycle-forecast');

// ---------------------------------------------------------------- schéma
db.exec(`
CREATE TABLE IF NOT EXISTS treatments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '💊',
  dose TEXT,                                -- « 1 comprimé 75 µg »
  instructions TEXT,                        -- « À jeun, 30 min avant le petit-déjeuner »
  times TEXT NOT NULL DEFAULT '["08:00"]',  -- heures de prise
  days TEXT,                                -- JSON [0..6] (0 = dimanche) ou NULL = tous les jours
  start_date TEXT NOT NULL,
  end_date TEXT,                            -- NULL = au long cours
  remind INTEGER NOT NULL DEFAULT 1,
  remind_again INTEGER NOT NULL DEFAULT 60, -- relance (minutes) si rien n'est coché, 0 = non
  stock REAL,                               -- prises restantes (NULL = pas de suivi)
  stock_alert INTEGER NOT NULL DEFAULT 7,   -- prévenir quand il reste N jours
  stock_warned INTEGER NOT NULL DEFAULT 0,
  rx_until TEXT,                            -- ordonnance valable jusqu'au
  rx_warned INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT '#a855f7',
  notes TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS treatment_doses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  treatment_id INTEGER NOT NULL REFERENCES treatments(id) ON DELETE CASCADE,
  date TEXT NOT NULL,                       -- jour prévu
  time TEXT NOT NULL,                       -- heure prévue
  status TEXT NOT NULL,                     -- taken | skipped | snoozed
  at TEXT NOT NULL,                         -- ISO : heure de prise, ou fin du report
  by TEXT,
  UNIQUE (treatment_id, date, time)
);
CREATE INDEX IF NOT EXISTS idx_doses_date ON treatment_doses(date);

CREATE TABLE IF NOT EXISTS cycle_profiles (
  member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  private INTEGER NOT NULL DEFAULT 0,       -- 1 = détails visibles uniquement par la personne
  notify INTEGER NOT NULL DEFAULT 1,
  iron_boost INTEGER NOT NULL DEFAULT 1,    -- plats riches en fer mis en avant pendant les règles
  fertility INTEGER NOT NULL DEFAULT 0,     -- afficher la fenêtre de fertilité estimée
  cycle_len INTEGER NOT NULL DEFAULT 28,    -- valeurs de départ, remplacées par les moyennes
  period_len INTEGER NOT NULL DEFAULT 5,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS cycle_days (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  flow INTEGER NOT NULL DEFAULT 0,          -- 0 rien · 1 spotting · 2 léger · 3 moyen · 4 abondant
  symptoms TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (member_id, date)
);
-- bilan du jour (rempli depuis la notification du soir) : notes 1 à 5
CREATE TABLE IF NOT EXISTS cycle_checkins (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  energy INTEGER,                           -- 1 épuisée … 5 pleine d'énergie
  mood INTEGER,                             -- 1 très bas … 5 au top
  food INTEGER,                             -- 1 déséquilibrée … 5 équilibrée
  sleep INTEGER,                            -- qualité de la nuit précédente
  stress INTEGER,                           -- 1 zen … 5 très stressée
  pain INTEGER,                             -- 1 aucune … 5 fortes
  sport INTEGER,                            -- 0 / 1 / NULL
  note TEXT,
  by TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (member_id, date)
);
`);
{ // migrations : bilan quotidien
  const cols = db.prepare('PRAGMA table_info(cycle_profiles)').all().map((c) => c.name);
  if (!cols.includes('checkin')) db.exec('ALTER TABLE cycle_profiles ADD COLUMN checkin INTEGER NOT NULL DEFAULT 1');
  if (!cols.includes('checkin_time')) db.exec("ALTER TABLE cycle_profiles ADD COLUMN checkin_time TEXT NOT NULL DEFAULT '20:45'");
  if (!cols.includes('checkin_snooze')) db.exec('ALTER TABLE cycle_profiles ADD COLUMN checkin_snooze TEXT');
}
{ // migrations : pertes hors règles (bilan quotidien)
  const cols = db.prepare('PRAGMA table_info(cycle_checkins)').all().map((c) => c.name);
  if (!cols.includes('disch')) db.exec('ALTER TABLE cycle_checkins ADD COLUMN disch INTEGER'); // 0 non · 1 oui · NULL non renseigné
  if (!cols.includes('disch_type')) db.exec('ALTER TABLE cycle_checkins ADD COLUMN disch_type TEXT');
  if (!cols.includes('disch_amount')) db.exec('ALTER TABLE cycle_checkins ADD COLUMN disch_amount INTEGER');
  if (!cols.includes('disch_signs')) db.exec("ALTER TABLE cycle_checkins ADD COLUMN disch_signs TEXT NOT NULL DEFAULT '[]'");
}

const SYMPTOMS = [
  ['crampes', '😣', 'Crampes'], ['fatigue', '😴', 'Fatigue'], ['tete', '🤕', 'Maux de tête'], ['ventre', '🎈', 'Ballonnements'],
  ['seins', '💗', 'Seins sensibles'], ['dos', '🦴', 'Mal de dos'], ['humeur', '🌧️', 'Moral en baisse'], ['irritable', '⚡', 'Irritabilité'],
  ['fringale', '🍫', 'Fringales'], ['nausee', '🤢', 'Nausées'], ['peau', '🫧', 'Boutons'], ['sommeil', '🌙', 'Sommeil agité'],
];
/** Critères du bilan quotidien : [clé, emoji, libellé, bas, haut, « plus haut = mieux »] */
const METRICS = [
  ['energy', '🔋', 'Énergie', 'Épuisée', 'En pleine forme', true],
  ['mood', '🙂', 'Moral', 'Très bas', 'Au top', true],
  ['food', '🥗', 'Alimentation', 'Déséquilibrée', 'Équilibrée', true],
  ['sleep', '🌙', 'Sommeil', 'Très mauvaise nuit', 'Excellente nuit', true],
  ['stress', '🌪️', 'Stress', 'Zen', 'Très stressée', false],
  ['pain', '🩹', 'Douleurs', 'Aucune', 'Fortes', false],
];
const METRIC_KEYS = METRICS.map((m) => m[0]);
/** Pertes hors règles : elles ne comptent jamais dans le calcul du cycle. */
const DISCHARGE_TYPES = [
  ['blanches', '⚪', 'Blanches / crémeuses'], ['claires', '💧', 'Claires et étirables'], ['brunes', '🟤', 'Brunâtres'],
  ['saignement', '🩸', 'Petits saignements'], ['jaunes', '🟡', 'Jaunâtres / verdâtres'], ['autre', '❔', 'Autre'],
];
const DISCHARGE_AMOUNTS = [[1, 'Légères'], [2, 'Moyennes'], [3, 'Abondantes']];
const DISCHARGE_SIGNS = [['odeur', '👃', 'Odeur inhabituelle'], ['demangeaisons', '🌾', 'Démangeaisons'], ['brulures', '🔥', 'Brûlures']];
const labelOf = (list, k) => list.find((x) => x[0] === k)?.at(-1) || '';
const FLOWS = [[0, '—', 'Pas de règles'], [1, '🩸', 'Spotting'], [2, '💧', 'Léger'], [3, '💧💧', 'Moyen'], [4, '💧💧💧', 'Abondant']];

// ---------------------------------------------------------------- utilitaires
class BadRequest extends Error {}
class Forbidden extends Error {}
const bad = (m) => { throw new BadRequest(m); };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const str = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
const nowIso = () => new Date().toISOString();
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const toMin = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const dateOrNull = (v) => (v == null || v === '' ? null : DATE_RE.test(v) ? v : bad(`Date invalide : ${v}`));
const fmtDate = (k) => new Date(`${k}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });

let broadcast = () => {};
function setBroadcast(fn) { broadcast = fn; }

const member = (id) => db.prepare('SELECT * FROM members WHERE id = ?').get(Number(id));
const memberOrBad = (id) => member(id) || bad('Membre inconnu');

// ================================================================ TRAITEMENTS
const trtOut = (t) => t && { ...t, times: J(t.times, []), days: J(t.days, null), remind: !!t.remind, active: !!t.active };
const trtById = (id) => db.prepare('SELECT * FROM treatments WHERE id = ?').get(Number(id));

/** Heures de prise prévues ce jour-là (vide si le traitement ne s'applique pas). */
function timesOn(t, k) {
  const tt = trtOut(t);
  if (k < tt.start_date || (tt.end_date && k > tt.end_date)) return [];
  if (tt.days && !tt.days.includes(new Date(`${k}T12:00:00`).getDay())) return [];
  return [...tt.times].sort();
}
const dosesPerDay = (t) => {
  const tt = trtOut(t);
  return tt.times.length * (tt.days ? tt.days.length / 7 : 1);
};
const daysLeft = (t) => (t.stock == null ? null : Math.floor(t.stock / Math.max(dosesPerDay(t), 0.01)));

function trtFields(b, cur = {}) {
  const m = { ...cur, ...b };
  const times = (Array.isArray(m.times) ? m.times : J(m.times, [])).filter((x) => TIME_RE.test(x));
  const uniqTimes = [...new Set(times)].sort().slice(0, 8);
  if (!uniqTimes.length) bad('Ajoute au moins une heure de prise');
  const daysIn = Array.isArray(m.days) ? m.days : J(m.days, null);
  const days = Array.isArray(daysIn) ? [...new Set(daysIn.map(Number).filter((d) => d >= 0 && d <= 6))].sort() : null;
  if (days && !days.length) bad('Choisis au moins un jour');
  const start = dateOrNull(m.start_date) || toKey(new Date());
  const end = dateOrNull(m.end_date);
  if (end && end < start) bad('La date de fin est avant la date de début');
  const stock = m.stock == null || m.stock === '' ? null : Number(String(m.stock).replace(',', '.'));
  if (stock != null && (!Number.isFinite(stock) || stock < 0)) bad('Stock invalide');
  return {
    member_id: memberOrBad(m.member_id).id,
    name: str(m.name, 80) || bad('Nom du traitement requis'),
    emoji: str(m.emoji, 8) || '💊',
    dose: str(m.dose, 80),
    instructions: str(m.instructions, 200),
    times: JSON.stringify(uniqTimes),
    days: days && days.length < 7 ? JSON.stringify(days) : null,
    start_date: start,
    end_date: end,
    remind: m.remind === false || m.remind === 0 ? 0 : 1,
    remind_again: [0, 15, 30, 60, 120].includes(Number(m.remind_again)) ? Number(m.remind_again) : 60,
    stock,
    stock_alert: Math.min(60, Math.max(1, Math.round(Number(m.stock_alert) || 7))),
    rx_until: dateOrNull(m.rx_until),
    color: COLOR_RE.test(m.color || '') ? m.color : '#a855f7',
    notes: str(m.notes, 1000),
    active: m.active === false || m.active === 0 ? 0 : 1,
  };
}

/** Prises du jour (tous les traitements actifs ce jour-là) avec leur statut. */
function dosesOn(k, memberIds = null) {
  const list = [];
  const rows = db.prepare('SELECT * FROM treatments ORDER BY member_id, name').all();
  const done = new Map(db.prepare('SELECT * FROM treatment_doses WHERE date = ?').all(k).map((d) => [`${d.treatment_id}|${d.time}`, d]));
  for (const t of rows) {
    if (memberIds && !memberIds.includes(t.member_id)) continue;
    for (const time of timesOn(t, k)) {
      const d = done.get(`${t.id}|${time}`);
      list.push({ treatment_id: t.id, member_id: t.member_id, name: t.name, emoji: t.emoji, dose: t.dose, instructions: t.instructions,
        color: t.color, date: k, time, status: d ? d.status : null, at: d ? d.at : null, by: d ? d.by : null });
    }
  }
  return list.sort((a, b) => a.time.localeCompare(b.time));
}

/** Observance : 14 derniers jours (pastilles) et taux sur 30 jours. */
function adherence(t, today = toKey(new Date())) {
  const from = addDays(today, -29);
  const rows = db.prepare("SELECT date, time, status FROM treatment_doses WHERE treatment_id = ? AND date >= ? AND status != 'snoozed'").all(t.id, from);
  const by = new Map(rows.map((r) => [`${r.date}|${r.time}`, r.status]));
  let expected = 0; let taken = 0; const days = [];
  for (let i = 29; i >= 0; i--) {
    const k = addDays(today, -i);
    const ts = timesOn(t, k);
    if (k === today) { // aujourd'hui : seules les prises passées comptent
      const now = hm(new Date());
      const st = ts.map((x) => by.get(`${k}|${x}`));
      days.push({ date: k, s: !ts.length ? 'none' : st.every((s) => s === 'taken') ? 'ok' : st.some((s) => s) ? 'partial' : 'todo' });
      for (const x of ts) if (x <= now || by.get(`${k}|${x}`)) { expected++; if (by.get(`${k}|${x}`) === 'taken') taken++; }
      continue;
    }
    const st = ts.map((x) => by.get(`${k}|${x}`));
    expected += ts.length; taken += st.filter((s) => s === 'taken').length;
    if (i < 14) {
      days.push({ date: k, s: !ts.length ? 'none' : st.every((s) => s === 'taken') ? 'ok' : st.every((s) => s === 'skipped') ? 'skip'
        : st.some((s) => s === 'taken') ? 'partial' : 'miss' });
    }
  }
  return { rate: expected ? Math.round((taken / expected) * 100) : null, days };
}

function setDose({ treatment_id, date, time, status, minutes }, by) {
  const t = trtById(treatment_id) || bad('Traitement introuvable');
  if (!DATE_RE.test(date || '') || !TIME_RE.test(time || '')) bad('Prise invalide');
  const cur = db.prepare('SELECT * FROM treatment_doses WHERE treatment_id = ? AND date = ? AND time = ?').get(t.id, date, time);
  const wasTaken = cur?.status === 'taken';
  if (status === 'undo') {
    db.prepare('DELETE FROM treatment_doses WHERE treatment_id = ? AND date = ? AND time = ?').run(t.id, date, time);
  } else {
    if (!['taken', 'skipped', 'snoozed'].includes(status)) bad('Statut invalide');
    const at = status === 'snoozed' ? new Date(Date.now() + Math.min(240, Math.max(5, Number(minutes) || 15)) * 60000).toISOString() : nowIso();
    db.prepare(`INSERT INTO treatment_doses (treatment_id, date, time, status, at, by) VALUES (?,?,?,?,?,?)
      ON CONFLICT(treatment_id, date, time) DO UPDATE SET status = excluded.status, at = excluded.at, by = excluded.by`)
      .run(t.id, date, time, status, at, by || null);
  }
  const isTaken = status === 'taken';
  if (t.stock != null && wasTaken !== isTaken) {
    db.prepare('UPDATE treatments SET stock = MAX(0, stock + ?) WHERE id = ?').run(isTaken ? -1 : 1, t.id);
  }
  checkStock(trtById(t.id)).catch((e) => console.error('[soins] stock', e.message));
  if (isTaken && !wasTaken && by) notifier.fire('careDose', by, t, time);
  broadcast('care', by);
  return dosesOn(date).find((d) => d.treatment_id === t.id && d.time === time) || null;
}

// --- alertes : stock bas & ordonnance → tâche dans le Kanban + notification
function createTask(title, icon, memberId, due, notes) {
  const pos = db.prepare("SELECT COALESCE(MIN(position), 0) - 1 AS p FROM tasks WHERE status = 'todo'").get().p;
  db.prepare(`INSERT INTO tasks (title, notes, icon, status, position, member_ids, priority, due_date, created_by)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(title, notes || '', icon, 'todo', pos, JSON.stringify([memberId]), 2, due, 'auto');
}
function careRecipients(memberId) {
  const own = db.prepare(`SELECT DISTINCT u.email FROM users u JOIN push_subscriptions p ON p.email = u.email WHERE u.member_id = ?`)
    .all(memberId).map((r) => r.email);
  return own.length ? own : push.recipientsFor([memberId]);
}
const notifier = require('./notify');
const notify = (type, emails, payload, opts = {}) => notifier.send(type, emails, payload, opts);

async function checkStock(t, today = toKey(new Date())) {
  if (!t || !t.active) return;
  const m = member(t.member_id);
  if (t.stock != null && !t.stock_warned) {
    const left = daysLeft(t);
    if (left != null && left <= t.stock_alert && (!t.end_date || t.end_date > addDays(today, left))) {
      db.prepare('UPDATE treatments SET stock_warned = 1 WHERE id = ?').run(t.id);
      const out = addDays(today, left);
      createTask(`Pharmacie : ${t.name} (${m.name})`, '💊', t.member_id, addDays(out, -2) < today ? today : addDays(out, -2),
        `Plus que ${t.stock} prise(s), soit environ ${left} jour(s) — fin du stock vers le ${fmtDate(out)}.`);
      await notify('care_stock', careRecipients(t.member_id), {
        title: `💊 ${t.name} : plus que ${left} jour${left > 1 ? 's' : ''} de traitement`,
        body: `${m.name} · Tâche « Pharmacie » ajoutée. Pense à l'ordonnance.`, tag: `care-stock-${t.id}`, url: '/#/taches' }, { member_ids: [t.member_id] });
    }
  }
  if (t.rx_until && !t.rx_warned && today >= addDays(t.rx_until, -21)) {
    db.prepare('UPDATE treatments SET rx_warned = 1 WHERE id = ?').run(t.id);
    createTask(`RDV médecin : renouveler l'ordonnance ${t.name} (${m.name})`, '🩺', t.member_id, addDays(t.rx_until, -7),
      `Ordonnance valable jusqu'au ${fmtDate(t.rx_until)}. Penser à la prise de sang si besoin.`);
    await notify('care_stock', careRecipients(t.member_id), {
      title: `🩺 Ordonnance ${t.name} : fin le ${fmtDate(t.rx_until)}`,
      body: `${m.name} · Tâche « RDV médecin » ajoutée au Kanban.`, tag: `care-rx-${t.id}`, url: '/#/taches' }, { member_ids: [t.member_id] });
  }
}

// ================================================================ CYCLE
const profOut = (p) => p && { ...p, private: !!p.private, notify: !!p.notify, iron_boost: !!p.iron_boost, fertility: !!p.fertility, checkin: !!p.checkin };
const profile = (mid) => db.prepare('SELECT * FROM cycle_profiles WHERE member_id = ?').get(Number(mid));
/** Les détails d'un profil privé ne sont visibles que par la personne elle-même. */
const canSee = (p, user) => !p.private || (user && user.member_id === p.member_id);
function guardCycle(mid, user) {
  const p = profile(mid);
  if (!p) bad('Suivi du cycle non activé pour ce membre');
  if (!canSee(p, user)) throw new Forbidden('Suivi privé');
  return p;
}

const avg = (a) => (a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length) : null);

const MERGE_DAYS = 10; // du sang noté moins de 10 jours après le début appartient aux mêmes règles, pas à un nouveau cycle

/**
 * Fourchette des prochaines règles : 1 chance sur 2 (core) et 8 chances sur 10 (low → high), probabilité par jour.
 * Recalculée chaque jour en tenant compte du fait que les règles ne sont pas encore arrivées.
 */
function forecast(lastStart, lengths, usual, today) {
  const dist = fc.lengthDistribution(lengths, usual);
  const expectedLen = fc.median(dist);
  const usualRange = fc.range(dist, 0.8);
  const elapsed = daysBetween(lastStart, today);
  const left = fc.notBefore(dist, elapsed);
  if (!left.size) return { expectedLen, maxLen: usualRange.to, nextLen: elapsed, out: null };
  const wide = fc.range(left, 0.8); const core = fc.range(left, 0.5);
  const at = (len) => addDays(lastStart, len);
  const days = [...left].filter(([len]) => len >= wide.from && len <= wide.to).map(([len, p]) => ({ date: at(len), p: Math.round(p * 1000) / 1000 }));
  const week = [...left].reduce((s, [len, p]) => s + (len < elapsed + 7 ? p : 0), 0);
  return { expectedLen, maxLen: usualRange.to, nextLen: fc.median(left),
    out: { low: at(wide.from), high: at(wide.to), core_low: at(core.from), core_high: at(core.to), week: Math.round(week * 100) / 100, days } };
}

/** Règles (jours ≥ « léger »), cycles, moyennes et prévisions. */
function cycleInfo(mid, today = toKey(new Date())) {
  const p = profile(mid);
  if (!p) return null;
  const days = db.prepare('SELECT date, flow, symptoms, note FROM cycle_days WHERE member_id = ? ORDER BY date')
    .all(mid).map((d) => ({ ...d, symptoms: J(d.symptoms, []) }));
  const periods = [];
  for (const d of days) {
    if (d.flow < 2) continue;
    const last = periods.at(-1);
    if (last && daysBetween(last.end, d.date) <= 2) last.end = d.date;
    else if (last && daysBetween(last.start, d.date) < MERGE_DAYS) { if (daysBetween(last.end, d.date) <= 4) last.end = d.date; }
    else periods.push({ start: d.date, end: d.date });
  }
  periods.forEach((x) => { x.len = daysBetween(x.start, x.end) + 1; });
  const cycles = [];
  for (let i = 1; i < periods.length; i++) {
    const len = daysBetween(periods[i - 1].start, periods[i].start);
    cycles.push({ start: periods[i - 1].start, len, ok: len >= 18 && len <= 50 });
  }
  const yesterday = addDays(today, -1);
  const last = periods.at(-1) || null;
  const ongoing = last && last.end >= yesterday;
  const okCycles = cycles.filter((c) => c.ok).map((c) => c.len);
  const validCycles = okCycles.slice(-6);
  // un seul jour noté = seule la date de début a été saisie, on ne connaît pas la durée
  const closed = periods.filter((x) => !(x === last && ongoing) && x.len > 1).slice(-6).map((x) => x.len);
  const avgCycle = avg(validCycles) || p.cycle_len;
  const avgPeriod = avg(closed) || p.period_len;

  const todayEntry = days.find((d) => d.date === today);
  let inPeriod = false;
  if (todayEntry && (todayEntry.flow > 0 || todayEntry.symptoms.length || todayEntry.note)) inPeriod = todayEntry.flow >= 2;
  else if (last && ongoing) inPeriod = daysBetween(last.start, today) + 1 <= Math.max(avgPeriod, last.len);
  // plus de règles notées alors qu'elles « auraient dû » continuer : on considère la fin (rien noté depuis 2 jours)

  const checkins = db.prepare('SELECT * FROM cycle_checkins WHERE member_id = ? ORDER BY date').all(mid)
    .map(({ member_id, updated_at, ...c }) => ({ ...c, sport: c.sport == null ? null : !!c.sport,
      disch: c.disch == null ? null : !!c.disch, disch_signs: J(c.disch_signs, []) }));
  const out = {
    member_id: p.member_id, profile: profOut(p), days, checkins, periods: periods.slice(-24), cycles: cycles.slice(-24),
    avg_cycle: avgCycle, avg_period: avgPeriod, n_cycles: validCycles.length, from_history: validCycles.length > 0,
    today, in_period: inPeriod, period_day: inPeriod && last ? daysBetween(last.start, today) + 1 : null,
    day_of_cycle: last ? daysBetween(last.start, today) + 1 : null,
    next_start: null, next_in: null, expected_start: null, overdue: 0, late: 0, forecast: null, predicted: [], ovulation: null, fertile: null,
  };
  if (!last) return out;
  const f = forecast(last.start, okCycles, p.cycle_len, today);
  const next = addDays(last.start, f.nextLen);
  out.forecast = f.out;
  out.next_start = next;                                   // date la plus probable à ce jour
  out.next_in = daysBetween(today, next);
  out.expected_start = addDays(last.start, f.expectedLen); // date prévue au départ, sans tenir compte de l'attente
  if (!inPeriod) {
    out.overdue = Math.max(0, daysBetween(out.expected_start, today));
    if (today > addDays(last.start, f.maxLen)) out.late = out.overdue; // « retard » seulement une fois la fourchette dépassée
  }
  // prévisions : prochaine(s) règles sur ~3 cycles
  let s = out.late ? today : next;
  if (inPeriod) {
    out.predicted.push({ start: addDays(last.start, 0), end: addDays(last.start, Math.max(avgPeriod, last.len) - 1), current: true });
  }
  for (let i = 0; i < 3; i++) {
    out.predicted.push({ start: s, end: addDays(s, avgPeriod - 1) });
    s = addDays(s, f.expectedLen);
  }
  if (p.fertility && !out.late) {
    let ov = addDays(out.expected_start, -14);
    if (ov < addDays(today, -1)) ov = addDays(next, f.expectedLen - 14); // déjà passée : celle du cycle suivant
    out.ovulation = ov;
    out.fertile = { start: addDays(ov, -5), end: addDays(ov, 1) };
  }
  return out;
}

/** Vue d'un profil pour un utilisateur (résumé seul si privé). */
function cycleFor(mid, user) {
  const p = profile(mid);
  if (!p) return null;
  if (canSee(p, user)) return cycleInfo(mid);
  return { member_id: p.member_id, hidden: true, profile: { member_id: p.member_id, private: true, iron_boost: !!p.iron_boost } };
}

/** Jours où mettre en avant les plats riches en fer (règles en cours ou prévues), sur les 3 semaines à venir. */
function ironInfo(today = toKey(new Date())) {
  const dates = new Set(); const who = [];
  for (const p of db.prepare('SELECT * FROM cycle_profiles WHERE iron_boost = 1').all()) {
    const c = cycleInfo(p.member_id, today);
    if (!c || !c.periods.length) continue;
    const horizon = addDays(today, 21);
    let used = false;
    for (const r of c.predicted) {
      for (let k = r.start < today ? today : r.start; k <= r.end && k <= horizon; k = addDays(k, 1)) { dates.add(k); used = true; }
    }
    if (c.late && c.late <= 10) { for (let i = 0; i < 2; i++) dates.add(addDays(today, i)); used = true; }
    if (used) who.push({ member_id: p.member_id, name: p.private ? null : member(p.member_id)?.name, now: c.in_period });
  }
  return { dates: [...dates].sort(), who };
}

function dayFields(b) {
  const flow = Math.min(4, Math.max(0, Math.round(Number(b.flow) || 0)));
  const keys = new Set(SYMPTOMS.map((s) => s[0]));
  const symptoms = (Array.isArray(b.symptoms) ? b.symptoms : []).filter((s) => keys.has(s));
  return { flow, symptoms: JSON.stringify([...new Set(symptoms)]), note: str(b.note, 500) };
}
function saveDay(mid, date, b, by) {
  const f = dayFields(b);
  db.prepare(`INSERT INTO cycle_days (member_id, date, flow, symptoms, note, by, updated_at) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(member_id, date) DO UPDATE SET flow = excluded.flow, symptoms = excluded.symptoms, note = excluded.note,
      by = excluded.by, updated_at = excluded.updated_at`).run(mid, date, f.flow, f.symptoms, f.note, by || null, nowIso());
}
/** « Mes règles ont commencé » : ce jour en « moyen » (sans écraser une saisie existante). */
function startPeriod(mid, date, by) {
  const cur = db.prepare('SELECT * FROM cycle_days WHERE member_id = ? AND date = ?').get(mid, date);
  saveDay(mid, date, { flow: cur && cur.flow >= 2 ? cur.flow : 3, symptoms: cur ? J(cur.symptoms, []) : [], note: cur?.note }, by);
}

/** Bilan du jour : notes 1–5 (null = non renseigné). Les symptômes, s'ils sont fournis, vont dans le jour du cycle. */
function checkinFields(b, cur) {
  const f = {};
  for (const k of METRIC_KEYS) {
    const v = b[k];
    if (v == null || v === '') { f[k] = null; continue; }
    const n = Math.round(Number(v));
    if (!(n >= 1 && n <= 5)) bad(`Note invalide (${k})`);
    f[k] = n;
  }
  f.sport = b.sport == null ? null : b.sport ? 1 : 0;
  f.note = str(b.note, 500);
  Object.assign(f, dischargeFields(b, cur));
  if (METRIC_KEYS.every((k) => f[k] == null) && f.sport == null && f.disch == null && !f.note) bad('Bilan vide');
  return f;
}
/** Champ absent (ancienne version de l'appli en cache) : on garde ce qui était noté. */
function dischargeFields(b, cur) {
  if (b.disch === undefined) {
    return { disch: cur?.disch ?? null, disch_type: cur?.disch_type ?? null, disch_amount: cur?.disch_amount ?? null,
      disch_signs: cur?.disch_signs ?? '[]' };
  }
  const disch = b.disch == null ? null : b.disch ? 1 : 0;
  if (!disch) return { disch, disch_type: null, disch_amount: null, disch_signs: '[]' };
  const amount = Number(b.disch_amount);
  const signs = Array.isArray(b.disch_signs) ? b.disch_signs : [];
  return {
    disch,
    disch_type: DISCHARGE_TYPES.some((x) => x[0] === b.disch_type) ? b.disch_type : null,
    disch_amount: DISCHARGE_AMOUNTS.some((x) => x[0] === amount) ? amount : null,
    disch_signs: JSON.stringify(DISCHARGE_SIGNS.map((x) => x[0]).filter((k) => signs.includes(k))),
  };
}
function saveCheckin(mid, date, b, by) {
  const f = checkinFields(b, db.prepare('SELECT * FROM cycle_checkins WHERE member_id = ? AND date = ?').get(mid, date));
  db.prepare(`INSERT INTO cycle_checkins (member_id, date, energy, mood, food, sleep, stress, pain, sport, note, by, updated_at, disch, disch_type, disch_amount, disch_signs)
    VALUES (@mid,@date,@energy,@mood,@food,@sleep,@stress,@pain,@sport,@note,@by,@at,@disch,@disch_type,@disch_amount,@disch_signs)
    ON CONFLICT(member_id, date) DO UPDATE SET energy=excluded.energy, mood=excluded.mood, food=excluded.food, sleep=excluded.sleep,
      stress=excluded.stress, pain=excluded.pain, sport=excluded.sport, note=excluded.note, by=excluded.by, updated_at=excluded.updated_at,
      disch=excluded.disch, disch_type=excluded.disch_type, disch_amount=excluded.disch_amount, disch_signs=excluded.disch_signs`)
    .run({ ...f, mid, date, by: by || null, at: nowIso() });
  if (Array.isArray(b.symptoms)) {
    const cur = db.prepare('SELECT * FROM cycle_days WHERE member_id = ? AND date = ?').get(mid, date);
    if (cur || b.symptoms.length) saveDay(mid, date, { flow: cur ? cur.flow : 0, symptoms: b.symptoms, note: cur?.note }, by);
  }
  db.prepare('UPDATE cycle_profiles SET checkin_snooze = NULL WHERE member_id = ?').run(mid);
}

// ================================================================ API
const router = express.Router();
const wrap = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (!res.headersSent) res.status(req.method === 'POST' ? 201 : 200).json(out);
  } catch (e) {
    if (e instanceof BadRequest) return res.status(400).json({ error: e.message });
    if (e instanceof Forbidden) return res.status(403).json({ error: e.message });
    console.error('[soins]', e);
    res.status(500).json({ error: e.message || 'Erreur serveur' });
  }
};

router.get('/state', wrap((req) => {
  const today = toKey(new Date());
  const treatments = db.prepare('SELECT * FROM treatments ORDER BY active DESC, member_id, name').all();
  return {
    today,
    symptoms: SYMPTOMS, flows: FLOWS, metrics: METRICS,
    discharge: { types: DISCHARGE_TYPES, amounts: DISCHARGE_AMOUNTS, signs: DISCHARGE_SIGNS },
    treatments: treatments.map((t) => ({ ...trtOut(t), days_left: daysLeft(t), adherence: adherence(t, today) })),
    doses: { [today]: dosesOn(today), [addDays(today, 1)]: dosesOn(addDays(today, 1)) },
    recent: db.prepare('SELECT * FROM treatment_doses WHERE date >= ? ORDER BY date DESC, time DESC').all(addDays(today, -30)),
    cycles: db.prepare('SELECT member_id FROM cycle_profiles').all().map((p) => cycleFor(p.member_id, req.user)),
  };
}));

/** Pour la page Aujourd'hui : mes prises (et celles des enfants), mon cycle. */
router.get('/today', wrap((req) => {
  const today = toKey(new Date());
  const kids = db.prepare("SELECT id FROM members WHERE role = 'enfant'").all().map((m) => m.id);
  const mine = req.user.member_id ? [req.user.member_id, ...kids] : null;
  const p = req.user.member_id ? profile(req.user.member_id) : null;
  const c = p ? cycleInfo(p.member_id, today) : null;
  return {
    doses: dosesOn(today, mine),
    cycle: c && c.periods.length ? { member_id: c.member_id, in_period: c.in_period, period_day: c.period_day, day_of_cycle: c.day_of_cycle,
      next_start: c.next_start, next_in: c.next_in, late: c.late, low: c.forecast?.low, high: c.forecast?.high } : null,
    // bilan du soir pas encore rempli (affiché à partir de l'heure du rappel)
    checkin: p && p.checkin && hm(new Date()) >= p.checkin_time
      && !db.prepare('SELECT 1 FROM cycle_checkins WHERE member_id = ? AND date = ?').get(p.member_id, today) ? { member_id: p.member_id } : null,
  };
}));

router.post('/treatments', wrap((req) => {
  const f = trtFields(req.body || {});
  const r = db.prepare(`INSERT INTO treatments (member_id, name, emoji, dose, instructions, times, days, start_date, end_date, remind, remind_again,
    stock, stock_alert, rx_until, color, notes, active, created_by) VALUES (@member_id,@name,@emoji,@dose,@instructions,@times,@days,@start_date,
    @end_date,@remind,@remind_again,@stock,@stock_alert,@rx_until,@color,@notes,@active,@by)`).run({ ...f, by: req.user.email });
  const t = trtById(r.lastInsertRowid);
  checkStock(t).catch(() => {});
  broadcast('care', req.user.email);
  return trtOut(t);
}));
router.put('/treatments/:id', wrap((req) => {
  const cur = trtById(req.params.id) || bad('Traitement introuvable');
  const f = { ...trtFields(req.body || {}, trtOut(cur)), id: cur.id };
  // nouveau stock / nouvelle ordonnance : les alertes repartent
  f.stock_warned = f.stock != null && cur.stock != null && f.stock <= cur.stock ? cur.stock_warned : 0;
  f.rx_warned = f.rx_until === cur.rx_until ? cur.rx_warned : 0;
  db.prepare(`UPDATE treatments SET member_id=@member_id, name=@name, emoji=@emoji, dose=@dose, instructions=@instructions, times=@times, days=@days,
    start_date=@start_date, end_date=@end_date, remind=@remind, remind_again=@remind_again, stock=@stock, stock_alert=@stock_alert,
    stock_warned=@stock_warned, rx_until=@rx_until, rx_warned=@rx_warned, color=@color, notes=@notes, active=@active WHERE id=@id`).run(f);
  const t = trtById(cur.id);
  checkStock(t).catch(() => {});
  broadcast('care', req.user.email);
  return trtOut(t);
}));
/** Arrêter : fin aujourd'hui, l'historique reste. */
router.post('/treatments/:id/stop', wrap((req) => {
  const t = trtById(req.params.id) || bad('Traitement introuvable');
  const today = toKey(new Date());
  db.prepare('UPDATE treatments SET active = 0, end_date = ? WHERE id = ?').run(t.start_date > today ? t.start_date : today, t.id);
  broadcast('care', req.user.email);
  return trtOut(trtById(t.id));
}));
router.post('/treatments/:id/resume', wrap((req) => {
  const t = trtById(req.params.id) || bad('Traitement introuvable');
  db.prepare('UPDATE treatments SET active = 1, end_date = NULL WHERE id = ?').run(t.id);
  broadcast('care', req.user.email);
  return trtOut(trtById(t.id));
}));
router.delete('/treatments/:id', wrap((req) => {
  db.prepare('DELETE FROM treatments WHERE id = ?').run(Number(req.params.id));
  broadcast('care', req.user.email);
  return { ok: true };
}));
router.post('/doses', wrap((req) => setDose(req.body || {}, req.user.email)));

// --- cycle
router.post('/cycle/profiles', wrap((req) => {
  const m = memberOrBad((req.body || {}).member_id);
  db.prepare('INSERT OR IGNORE INTO cycle_profiles (member_id, private) VALUES (?, ?)').run(m.id, req.body.private ? 1 : 0);
  broadcast('care', req.user.email);
  return cycleFor(m.id, req.user);
}));
router.put('/cycle/profiles/:mid', wrap((req) => {
  const p = guardCycle(req.params.mid, req.user);
  const b = req.body || {};
  const f = {
    private: 'private' in b ? (b.private ? 1 : 0) : p.private,
    notify: 'notify' in b ? (b.notify ? 1 : 0) : p.notify,
    iron_boost: 'iron_boost' in b ? (b.iron_boost ? 1 : 0) : p.iron_boost,
    fertility: 'fertility' in b ? (b.fertility ? 1 : 0) : p.fertility,
    cycle_len: 'cycle_len' in b ? Math.min(45, Math.max(20, Math.round(Number(b.cycle_len) || 28))) : p.cycle_len,
    period_len: 'period_len' in b ? Math.min(10, Math.max(2, Math.round(Number(b.period_len) || 5))) : p.period_len,
    checkin: 'checkin' in b ? (b.checkin ? 1 : 0) : p.checkin,
    checkin_time: 'checkin_time' in b ? (TIME_RE.test(b.checkin_time || '') ? b.checkin_time : bad('Heure invalide')) : p.checkin_time,
    member_id: p.member_id,
  };
  // rendre privé : seulement par la personne elle-même (sinon on pourrait se « verrouiller » dehors par erreur)
  if (f.private && !p.private && req.user.member_id !== p.member_id) bad('Seule la personne concernée peut rendre son suivi privé');
  db.prepare(`UPDATE cycle_profiles SET private=@private, notify=@notify, iron_boost=@iron_boost, fertility=@fertility,
    cycle_len=@cycle_len, period_len=@period_len, checkin=@checkin, checkin_time=@checkin_time WHERE member_id=@member_id`).run(f);
  broadcast('care', req.user.email);
  return cycleFor(p.member_id, req.user);
}));
/** Désactiver le suivi ; avec ?purge=1 les données sont effacées. */
router.delete('/cycle/profiles/:mid', wrap((req) => {
  const p = guardCycle(req.params.mid, req.user);
  db.prepare('DELETE FROM cycle_profiles WHERE member_id = ?').run(p.member_id);
  if (req.query.purge === '1') {
    db.prepare('DELETE FROM cycle_days WHERE member_id = ?').run(p.member_id);
    db.prepare('DELETE FROM cycle_checkins WHERE member_id = ?').run(p.member_id);
  }
  broadcast('care', req.user.email);
  return { ok: true };
}));
router.put('/cycle/:mid/days/:date', wrap((req) => {
  const p = guardCycle(req.params.mid, req.user);
  const date = dateOrNull(req.params.date) || bad('Date requise');
  if (date > toKey(new Date())) bad('On ne note pas un jour futur');
  saveDay(p.member_id, date, req.body || {}, req.user.email);
  broadcast('care', req.user.email);
  return cycleInfo(p.member_id);
}));
router.delete('/cycle/:mid/days/:date', wrap((req) => {
  const p = guardCycle(req.params.mid, req.user);
  db.prepare('DELETE FROM cycle_days WHERE member_id = ? AND date = ?').run(p.member_id, req.params.date);
  broadcast('care', req.user.email);
  return cycleInfo(p.member_id);
}));
/** Règles commencées (ce jour, ou une date passée) */
router.post('/cycle/:mid/start', wrap((req) => {
  const p = guardCycle(req.params.mid, req.user);
  const date = dateOrNull((req.body || {}).date) || toKey(new Date());
  if (date > toKey(new Date())) bad('On ne note pas un jour futur');
  startPeriod(p.member_id, date, req.user.email);
  broadcast('care', req.user.email);
  return cycleInfo(p.member_id);
}));

/** Reprise d'historique : plusieurs débuts de règles passés. */
router.post('/cycle/:mid/starts', wrap((req) => {
  const p = guardCycle(req.params.mid, req.user);
  const dates = Array.isArray(req.body?.dates) ? req.body.dates.slice(0, 60).map((d) => dateOrNull(d) || bad('Date requise')) : [];
  if (!dates.length) bad('Ajoute au moins une date');
  if (dates.some((d) => d > toKey(new Date()))) bad('On ne note pas un jour futur');
  db.transaction(() => { for (const d of dates) startPeriod(p.member_id, d, req.user.email); })();
  broadcast('care', req.user.email);
  return cycleInfo(p.member_id);
}));

// --- bilan du jour
router.put('/cycle/:mid/checkins/:date', wrap((req) => {
  const p = guardCycle(req.params.mid, req.user);
  const date = dateOrNull(req.params.date) || bad('Date requise');
  if (date > toKey(new Date())) bad('On ne note pas un jour futur');
  saveCheckin(p.member_id, date, req.body || {}, req.user.email);
  broadcast('care', req.user.email);
  return cycleInfo(p.member_id);
}));
router.delete('/cycle/:mid/checkins/:date', wrap((req) => {
  const p = guardCycle(req.params.mid, req.user);
  db.prepare('DELETE FROM cycle_checkins WHERE member_id = ? AND date = ?').run(p.member_id, req.params.date);
  broadcast('care', req.user.email);
  return cycleInfo(p.member_id);
}));
/** Export tableur : un jour par ligne (règles, symptômes, bilan, jour du cycle). */
router.get('/cycle/:mid/export.csv', (req, res) => {
  let p;
  try { p = guardCycle(req.params.mid, req.user); } catch (e) { return res.status(e instanceof Forbidden ? 403 : 400).json({ error: e.message }); }
  const c = cycleInfo(p.member_id);
  const byDay = new Map();
  for (const d of c.days) byDay.set(d.date, { day: d });
  for (const k of c.checkins) byDay.set(k.date, { ...(byDay.get(k.date) || {}), ck: k });
  const starts = c.periods.map((x) => x.start);
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const symLabel = new Map(SYMPTOMS.map((x) => [x[0], x[2]]));
  const rows = [...byDay.keys()].sort().map((k) => {
    const { day, ck } = byDay.get(k);
    const st = starts.filter((x) => x <= k).at(-1);
    return [k, st ? daysBetween(st, k) + 1 : '', day ? FLOWS.find((f) => f[0] === day.flow)?.[2] : '',
      ...METRIC_KEYS.map((m) => ck?.[m] ?? ''), ck?.sport == null ? '' : ck.sport ? 'oui' : 'non',
      day ? day.symptoms.map((x) => symLabel.get(x) || x).join(', ') : '', [day?.note, ck?.note].filter(Boolean).join(' / '),
      ck?.disch == null ? '' : ck.disch ? 'oui' : 'non', labelOf(DISCHARGE_TYPES, ck?.disch_type), labelOf(DISCHARGE_AMOUNTS, ck?.disch_amount),
      (ck?.disch_signs || []).map((x) => labelOf(DISCHARGE_SIGNS, x)).join(', ')];
  });
  const head = ['date', 'jour du cycle', 'règles', ...METRICS.map((m) => `${m[2].toLowerCase()} (1-5)`), 'activité physique', 'symptômes', 'notes',
    'pertes hors règles', 'type de pertes', 'abondance', 'signes associés'];
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="cycle-${toKey(new Date())}.csv"`);
  res.send(`\ufeff${[head, ...rows].map((r) => r.map(q).join(';')).join('\n')}`);
});

/** Boutons des notifications (appelés par le service worker). */
router.post('/notification-action', wrap((req) => {
  const b = req.body || {};
  if (b.action === 'take') return setDose({ ...b, status: 'taken' }, req.user.email);
  if (b.action === 'snooze') return setDose({ ...b, status: 'snoozed', minutes: 15 }, req.user.email);
  if (b.action === 'period-start') {
    const p = guardCycle(b.member_id, req.user);
    startPeriod(p.member_id, toKey(new Date()), req.user.email);
    broadcast('care', req.user.email);
    return { ok: true };
  }
  if (b.action === 'checkin-later') {
    const p = guardCycle(b.member_id, req.user);
    db.prepare('UPDATE cycle_profiles SET checkin_snooze = ? WHERE member_id = ?').run(new Date(Date.now() + 60 * 60000).toISOString(), p.member_id);
    return { ok: true };
  }
  return bad('Action inconnue');
}));

// ================================================================ rappels
function once(key) {
  return db.prepare('INSERT OR IGNORE INTO notification_log(key) VALUES (?)').run(key).changes === 1;
}
const CYCLE_HOUR = '08:30';

async function tick(now = new Date()) {
  const today = toKey(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const inWindow = (min) => nowMin >= min && nowMin <= min + 3; // rattrapage après redémarrage

  // 1) prises
  const doses = dosesOn(today);
  const trts = new Map(db.prepare('SELECT * FROM treatments').all().map((t) => [t.id, t]));
  const members = new Map(db.prepare('SELECT * FROM members').all().map((m) => [m.id, m]));
  for (const d of doses) {
    const t = trts.get(d.treatment_id);
    if (!t || !t.remind || d.status === 'taken' || d.status === 'skipped') continue;
    let due = null; let key = null; let again = false;
    if (d.status === 'snoozed') {
      const until = new Date(d.at);
      if (toKey(until) === today && inWindow(until.getHours() * 60 + until.getMinutes())) { due = until; key = `care|snooze|${t.id}|${today}|${d.time}|${d.at}`; }
    } else if (inWindow(toMin(d.time))) { due = true; key = `care|dose|${t.id}|${today}|${d.time}`; }
    else if (t.remind_again && inWindow(toMin(d.time) + t.remind_again)) { due = true; again = true; key = `care|again|${t.id}|${today}|${d.time}`; }
    if (!due || !once(key)) continue;
    const m = members.get(t.member_id);
    const forKid = m && m.role === 'enfant';
    await notify('care_dose', careRecipients(t.member_id), {
      title: `${t.emoji} ${again ? 'Pas encore pris ? ' : ''}${t.name}${t.dose ? ` · ${t.dose}` : ''}`,
      body: [`Prise de ${d.time}`, forKid ? `${m.avatar} ${m.name}` : null, t.instructions].filter(Boolean).join(' · '),
      tag: `care-${t.id}-${d.time}`,
      url: '/#/sante?t=traitements',
      actions: [{ action: 'take', title: '✅ Pris' }, { action: 'snooze', title: '⏰ Dans 15 min' }],
      care: { treatment_id: t.id, date: today, time: d.time },
    }, { member_ids: [t.member_id], now });
  }

  // 2) stock & ordonnances (une fois par jour, en fin de matinée)
  if (inWindow(toMin('10:00')) && once(`care|daily|${today}`)) {
    for (const t of trts.values()) await checkStock(t, today);
  }

  // 3) bilan du soir : uniquement sur le(s) téléphone(s) de la personne concernée
  for (const p of db.prepare('SELECT * FROM cycle_profiles WHERE checkin = 1').all()) {
    let key = null;
    if (inWindow(toMin(p.checkin_time))) key = `care|checkin|${p.member_id}|${today}`;
    else if (p.checkin_snooze) {
      const until = new Date(p.checkin_snooze);
      if (toKey(until) === today && inWindow(until.getHours() * 60 + until.getMinutes())) key = `care|checkin|${p.member_id}|${today}|${p.checkin_snooze}`;
    }
    if (!key) continue;
    if (db.prepare('SELECT 1 FROM cycle_checkins WHERE member_id = ? AND date = ?').get(p.member_id, today)) continue;
    const emails = db.prepare('SELECT DISTINCT u.email FROM users u JOIN push_subscriptions s ON s.email = u.email WHERE u.member_id = ?')
      .all(p.member_id).map((r) => r.email);
    if (!emails.length || !once(key)) continue;
    const c = cycleInfo(p.member_id, today);
    const where = c && c.periods.length ? (c.in_period ? ` · règles J${c.period_day}` : ` · J${c.day_of_cycle} du cycle`) : '';
    await notify('cycle_checkin', emails, {
      title: '📝 Ton bilan du jour',
      body: `Énergie, moral, alimentation… 20 secondes pour suivre tes tendances${where}.`,
      tag: `care-checkin-${p.member_id}`, url: `/#/sante?t=cycle&bilan=${p.member_id}`,
      actions: [{ action: 'checkin-later', title: '⏰ Dans 1 h' }], care: { member_id: p.member_id },
    }, { now });
  }

  // 4) cycle : uniquement à la personne concernée
  if (inWindow(toMin(CYCLE_HOUR))) {
    for (const p of db.prepare('SELECT * FROM cycle_profiles WHERE notify = 1').all()) {
      const emails = db.prepare('SELECT DISTINCT u.email FROM users u JOIN push_subscriptions s ON s.email = u.email WHERE u.member_id = ?')
        .all(p.member_id).map((r) => r.email);
      if (!emails.length) continue;
      const c = cycleInfo(p.member_id, today);
      if (!c || !c.periods.length || c.in_period) continue;
      if (c.next_in === 2 && once(`care|cycle|soon|${p.member_id}|${c.periods.at(-1).start}`)) {
        await notify('cycle', emails, { title: '🌸 Règles prévues dans 2 jours environ',
          body: `Probables entre le ${fmtDate(c.forecast.low)} et le ${fmtDate(c.forecast.high)}. Prévision indicative.`,
          tag: `care-cycle-${p.member_id}`, url: '/#/sante?t=cycle' }, { now });
      } else if (c.overdue === 2 && once(`care|cycle|late|${p.member_id}|${c.periods.at(-1).start}`)) {
        await notify('cycle', emails, { title: '🌸 Tes règles ont commencé ?', body: 'Touche « Oui » pour les noter, sinon rien à faire.',
          tag: `care-cycle-${p.member_id}`, url: '/#/sante?t=cycle',
          actions: [{ action: 'period-start', title: '🩸 Oui, aujourd\'hui' }], care: { member_id: p.member_id } }, { now });
      }
    }
  }
}

function startCareScheduler() {
  const loop = () => tick().catch((e) => console.error('[soins] tick', e.message));
  setTimeout(() => { loop(); setInterval(loop, 60000).unref(); }, (60 - new Date().getSeconds()) * 1000 + 2500).unref();
}

module.exports = {
  router, setBroadcast, startCareScheduler, tick, cycleInfo, cycleFor, ironInfo, dosesOn, timesOn, adherence, setDose,
  checkStock, startPeriod, saveDay, saveCheckin, daysLeft, SYMPTOMS, FLOWS, METRICS, BadRequest,
};
