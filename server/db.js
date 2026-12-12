'use strict';
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'famille.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'enfant',      -- parent | enfant
  color TEXT NOT NULL DEFAULT '#7aa2f7',
  avatar TEXT NOT NULL DEFAULT '🙂',
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS users (
  email TEXT PRIMARY KEY,
  name TEXT,
  picture TEXT,
  member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
  refresh_token TEXT,
  calendar_scope INTEGER NOT NULL DEFAULT 0,
  last_login TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS routines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '⭐',
  member_ids TEXT NOT NULL DEFAULT '[]',
  start_time TEXT NOT NULL,                 -- HH:MM
  end_time TEXT,                            -- HH:MM ou NULL
  rule TEXT NOT NULL,                       -- JSON (voir recurrence.js)
  school_only INTEGER NOT NULL DEFAULT 0,   -- masqué pendant les vacances
  notify INTEGER NOT NULL DEFAULT 0,
  notify_before INTEGER NOT NULL DEFAULT 0, -- minutes
  show_on_display INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  icon TEXT NOT NULL DEFAULT '📌',
  status TEXT NOT NULL DEFAULT 'todo',      -- todo | doing | done
  position REAL NOT NULL DEFAULT 0,
  member_ids TEXT NOT NULL DEFAULT '[]',
  priority INTEGER NOT NULL DEFAULT 1,      -- 0 basse, 1 normale, 2 haute
  due_date TEXT,                            -- YYYY-MM-DD
  due_time TEXT,                            -- HH:MM
  recurrence TEXT,                          -- JSON règle ou NULL
  checklist TEXT NOT NULL DEFAULT '[]',     -- [{text, done}]
  show_on_display INTEGER NOT NULL DEFAULT 1,
  notify INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  icon TEXT NOT NULL DEFAULT '💬',
  start_date TEXT,
  end_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS holidays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  start_date TEXT NOT NULL,                 -- inclus
  end_date TEXT NOT NULL,                   -- inclus
  source TEXT NOT NULL DEFAULT 'manuel'
);

CREATE TABLE IF NOT EXISTS calendars (
  id TEXT NOT NULL,                         -- id Google
  email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#bb9af7',
  member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  show_on_display INTEGER NOT NULL DEFAULT 1,
  last_sync TEXT,
  PRIMARY KEY (id, email)
);

CREATE TABLE IF NOT EXISTS events (
  uid TEXT PRIMARY KEY,                     -- calendar|email|eventId
  calendar_id TEXT NOT NULL,
  email TEXT NOT NULL,
  title TEXT NOT NULL,
  location TEXT,
  start TEXT NOT NULL,                      -- ISO ou YYYY-MM-DD si journée entière
  end TEXT,
  all_day INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_events_start ON events(start);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  email TEXT NOT NULL REFERENCES users(email) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS notification_log (
  key TEXT PRIMARY KEY,
  sent_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS checks (
  date TEXT NOT NULL,
  item_key TEXT NOT NULL,
  checked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (date, item_key)
);
`);

// ---------- module Santé (fusion de l'appli « Sick ») ----------
// colonnes ajoutées aux membres : date de naissance et poids (pipettes dose-poids)
const memberCols = db.prepare('PRAGMA table_info(members)').all().map((c) => c.name);
if (!memberCols.includes('birthdate')) db.exec('ALTER TABLE members ADD COLUMN birthdate TEXT');
if (!memberCols.includes('weight_kg')) db.exec('ALTER TABLE members ADD COLUMN weight_kg REAL');
// suivi de croissance (poids / taille / IMC) : activé par défaut pour les enfants
if (!memberCols.includes('growth_tracking')) {
  db.exec('ALTER TABLE members ADD COLUMN growth_tracking INTEGER NOT NULL DEFAULT 0');
  db.exec("UPDATE members SET growth_tracking = 1 WHERE role = 'enfant'");
}
db.exec(`
CREATE TABLE IF NOT EXISTS growth (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  measured_on TEXT NOT NULL,                -- YYYY-MM-DD
  weight_kg REAL,
  height_cm REAL,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_growth_member ON growth(member_id, measured_on);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS medications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  detail TEXT,
  unit TEXT,
  default_dose REAL,
  min_interval_h REAL,                      -- intervalle minimum entre 2 prises (rappel)
  color TEXT NOT NULL DEFAULT '#0ea5e9',
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS temperatures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  value REAL NOT NULL,
  taken_at TEXT NOT NULL,                   -- ISO UTC
  method TEXT,
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_temp_member_time ON temperatures(member_id, taken_at);
CREATE TABLE IF NOT EXISTS intakes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  medication_id INTEGER NOT NULL REFERENCES medications(id) ON DELETE CASCADE,
  dose REAL,
  unit TEXT,
  taken_at TEXT NOT NULL,                   -- ISO UTC
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_intake_member_time ON intakes(member_id, taken_at);
`);

// Médicaments pré-remplis (premier lancement uniquement). Intervalles indicatifs, modifiables : se référer à la notice.
if (db.prepare('SELECT COUNT(*) AS n FROM medications').get().n === 0) {
  const ins = db.prepare('INSERT INTO medications (name, detail, unit, default_dose, min_interval_h, color) VALUES (?,?,?,?,?,?)');
  [
    ['Paracétamol', 'Doliprane, Dafalgan, Efferalgan…', 'mg', null, 6, '#0ea5e9'],
    ['Paracétamol sirop', 'Doliprane pédiatrique (pipette dose-poids)', 'kg', null, 6, '#38bdf8'],
    ['Ibuprofène', 'Advil, Nurofen, Spedifen…', 'mg', null, 6, '#f97316'],
    ['Ibuprofène sirop', 'Advil enfant (pipette dose-poids)', 'kg', null, 6, '#fb923c'],
    ['Spasfon', 'Phloroglucinol', 'cp', null, null, '#a855f7'],
    ['Smecta', 'Diosmectite', 'sachet', null, null, '#84cc16'],
    ['Lavage de nez', 'Sérum physiologique', 'dose', null, null, '#14b8a6'],
    ['Antibiotique', 'À renommer selon l’ordonnance', 'ml', null, null, '#e11d48'],
  ].forEach((m) => ins.run(...m));
}

// ---------- helpers ----------
function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

const JSON_FIELDS = ['member_ids', 'rule', 'recurrence', 'checklist'];
const BOOL_FIELDS = ['school_only', 'notify', 'show_on_display', 'active', 'enabled', 'all_day', 'calendar_scope'];
function hydrate(row) {
  if (!row) return row;
  const out = { ...row };
  for (const f of JSON_FIELDS) {
    if (f in out && typeof out[f] === 'string') {
      try { out[f] = JSON.parse(out[f]); } catch { /* garde la chaîne */ }
    }
  }
  for (const f of BOOL_FIELDS) if (f in out) out[f] = !!out[f];
  return out;
}

// ---------- données initiales ----------
function seed() {
  const count = db.prepare('SELECT COUNT(*) AS n FROM members').get().n;
  if (count > 0) return;

  const insM = db.prepare('INSERT INTO members(name, role, color, avatar, position, growth_tracking) VALUES (?,?,?,?,?,?)');
  const papa = insM.run('Papa', 'parent', '#7aa2f7', '🧔', 0, 0).lastInsertRowid;
  const maman = insM.run('Maman', 'parent', '#f7768e', '👩', 1, 0).lastInsertRowid;
  const eline = insM.run('Eline', 'enfant', '#9ece6a', '👧', 2, 1).lastInsertRowid;
  const selene = insM.run('Sélène', 'enfant', '#e0af68', '🧒', 3, 1).lastInsertRowid;
  const kids = [eline, selene];
  const all = [papa, maman, eline, selene];
  const parents = [papa, maman];
  const weekdays = [1, 2, 3, 4, 5];

  const insR = db.prepare(`INSERT INTO routines(title, icon, member_ids, start_time, end_time, rule, school_only, notify, notify_before)
    VALUES (?,?,?,?,?,?,?,?,?)`);
  const r = (title, icon, members, start, end, rule, school = 0, notify = 0, before = 0) =>
    insR.run(title, icon, JSON.stringify(members), start, end, JSON.stringify(rule), school, notify, before);

  r('Réveil et petit-déjeuner', '🥣', all, '07:00', '07:30', { type: 'weekly', days: weekdays }, 1);
  r('Brossage des dents et habillage', '🪥', kids, '07:30', '07:50', { type: 'weekly', days: weekdays }, 1);
  r('Départ pour l\'école', '🎒', all, '08:00', null, { type: 'weekly', days: [1, 2, 4, 5] }, 1, 1, 10);
  r('Devoirs d\'Eline', '📚', [eline], '18:00', '18:45', { type: 'weekly', days: [1, 2, 4] }, 1);
  r('Préparation du repas', '🍳', parents, '18:00', '18:45', { type: 'daily' });
  r('Repas des enfants', '🍽️', kids, '18:45', '19:15', { type: 'daily' });
  r('À la douche', '🛁', kids, '19:15', '19:45', { type: 'daily' }, 0, 1, 0);
  r('Histoire et dodo', '🌙', kids, '20:00', '20:30', { type: 'daily' });
  r('Récupérer Eline au judo', '🥋', [eline], '18:30', '18:45', { type: 'weekly', days: [4] }, 1, 1, 15);
  r('Lessive des draps parents', '🛏️', parents, '09:00', null, { type: 'monthly_nth', weekday: 1, nths: [1, 3] });
  r('Lessive des draps enfants', '🧺', kids, '09:00', null, { type: 'monthly_nth', weekday: 1, nths: [2, 4] });

  const insT = db.prepare(`INSERT INTO tasks(title, icon, status, position, member_ids, priority, recurrence, checklist) VALUES (?,?,?,?,?,?,?,?)`);
  insT.run('Préparer le sac de judo', '🥋', 'todo', 1, JSON.stringify([eline]), 1,
    JSON.stringify({ type: 'weekly', days: [4] }), JSON.stringify([{ text: 'Kimono', done: false }, { text: 'Gourde', done: false }]));
  insT.run('Prendre RDV chez le dentiste', '🦷', 'todo', 2, JSON.stringify([maman]), 2, null, '[]');
  insT.run('Faire les courses de la semaine', '🛒', 'doing', 1, JSON.stringify(parents), 1,
    JSON.stringify({ type: 'weekly', days: [6] }), '[]');

  db.prepare('INSERT INTO messages(text, icon) VALUES (?, ?)').run('Bienvenue sur le tableau de la famille !', '🏡');
}
seed();

module.exports = { db, getSetting, setSetting, hydrate, DATA_DIR };
