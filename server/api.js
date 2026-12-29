'use strict';
const express = require('express');
const { db, hydrate, getSetting, setSetting } = require('./db');
const config = require('./config');
const { requireAdmin, requireDisplay } = require('./auth');
const { buildAgenda } = require('./agenda');
const { describe, nextOccurrence, toKey, addDays } = require('./recurrence');
const { listHolidays, importSchoolHolidays } = require('./holidays');
const gcal = require('./google-calendar');
const push = require('./push');
const health = require('./health');
const care = require('./care');
const meals = require('./meals');

meals.setBroadcast(health.broadcast); // même flux temps réel que la Santé
care.setBroadcast(health.broadcast);
const activity = require('./activity');
const nutrition = require('./nutrition');
const notify = require('./notify');
const expenses = require('./expenses');
const budget = require('./budget');
expenses.setBroadcast(health.broadcast);
activity.setBroadcast(health.broadcast);

const api = express.Router();
// photo d'un plat : corps plus gros, réservé aux parents connectés
api.use('/nutrition/photo', requireAdmin, express.json({ limit: '6mb' }));
api.use(express.json({ limit: '200kb' }));

// ---------- validation ----------
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

class BadRequest extends Error {}
const bad = (msg) => { throw new BadRequest(msg); };

const str = (v, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));
const time = (v, required = false) => {
  if (v == null || v === '') return required ? bad('Heure requise (HH:MM)') : null;
  return TIME_RE.test(v) ? v : bad(`Heure invalide : ${v}`);
};
const date = (v) => {
  if (v == null || v === '') return null;
  return DATE_RE.test(v) ? v : bad(`Date invalide : ${v}`);
};
const ids = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isInteger) : []);
const bool = (v) => (v ? 1 : 0);

function rule(r, required = true) {
  if (!r) return required ? bad('Règle de récurrence requise') : null;
  const t = r.type;
  const out = { type: t };
  if (r.from) out.from = date(r.from);
  if (r.until) out.until = date(r.until);
  switch (t) {
    case 'daily': break;
    case 'weekly':
      out.days = ids(r.days).filter((d) => d >= 0 && d <= 6);
      if (!out.days.length) bad('Choisis au moins un jour');
      out.interval = Math.min(8, Math.max(1, Number(r.interval) || 1));
      if (out.interval > 1) out.anchor = date(r.anchor) || toKey(new Date());
      break;
    case 'monthly_nth':
      out.weekday = Number(r.weekday);
      if (!(out.weekday >= 0 && out.weekday <= 6)) bad('Jour de semaine invalide');
      out.nths = ids(r.nths).filter((n) => (n >= 1 && n <= 5) || n === -1);
      if (!out.nths.length) bad('Choisis au moins une semaine du mois');
      break;
    case 'monthly_day':
      out.day = Number(r.day);
      if (!(out.day >= 1 && out.day <= 31)) bad('Jour du mois invalide');
      break;
    case 'every_n_days':
      out.interval = Math.min(365, Math.max(1, Number(r.interval) || 1));
      out.anchor = date(r.anchor) || toKey(new Date());
      break;
    case 'once':
      out.date = date(r.date) || bad('Date requise');
      break;
    default:
      bad('Type de récurrence inconnu');
  }
  return out;
}

const wrap = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (out && typeof out.then === 'function') {
      out.then((v) => { if (!res.headersSent) res.json(v); }).catch((e) => fail(res, e));
    } else if (!res.headersSent) res.json(out);
  } catch (e) { fail(res, e); }
};
function fail(res, e) {
  if (e instanceof BadRequest) return res.status(400).json({ error: e.message });
  console.error('[api]', e);
  res.status(500).json({ error: e.message || 'Erreur serveur' });
}

// =====================================================================
//  ÉCRAN (tablette) — mot de passe ou session parent
// =====================================================================
const display = express.Router();
display.use(requireDisplay);

display.get('/state', wrap(() => {
  const today = toKey(new Date());
  const tomorrow = addDays(today, 1);
  const agenda = buildAgenda(today, tomorrow, { display: true });
  const messages = db.prepare(`SELECT id, text, icon FROM messages
      WHERE (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date >= ?) ORDER BY id DESC`).all(today, today);
  return {
    serverTime: new Date().toISOString(),
    members: db.prepare('SELECT id, name, color, avatar, role FROM members ORDER BY position, id').all(),
    today: agenda[today],
    tomorrow: agenda[tomorrow],
    messages,
    health: health.displaySummary(),
    meals: meals.displayMeals(),
    settings: displaySettings(),
  };
}));

display.post('/check', express.json(), wrap((req) => {
  const d = date(req.body.date) || toKey(new Date());
  const key = str(req.body.key, 300) || bad('Clé requise');
  if (req.body.checked) db.prepare('INSERT OR IGNORE INTO checks(date, item_key) VALUES (?,?)').run(d, key);
  else db.prepare('DELETE FROM checks WHERE date = ? AND item_key = ?').run(d, key);
  return { ok: true };
}));

let weatherCache = { at: 0, data: null };
display.get('/weather', wrap(async () => {
  if (Date.now() - weatherCache.at < 20 * 60000 && weatherCache.data) return weatherCache.data;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${config.latitude}&longitude=${config.longitude}`
    + '&current=temperature_2m,weather_code,is_day&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max'
    + '&timezone=Europe%2FParis&forecast_days=2';
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    weatherCache = {
      at: Date.now(),
      data: {
        temp: Math.round(j.current.temperature_2m),
        code: j.current.weather_code,
        isDay: !!j.current.is_day,
        max: Math.round(j.daily.temperature_2m_max[0]),
        min: Math.round(j.daily.temperature_2m_min[0]),
        rain: j.daily.precipitation_probability_max[0],
        tomorrow: { code: j.daily.weather_code[1], max: Math.round(j.daily.temperature_2m_max[1]), min: Math.round(j.daily.temperature_2m_min[1]) },
      },
    };
  } catch (e) {
    console.warn('[météo]', e.message);
    if (!weatherCache.data) return { unavailable: true };
  }
  return weatherCache.data;
}));

function displaySettings() {
  return {
    title: getSetting('display_title', 'Notre maison'),
    night_start: getSetting('night_start', '21:30'),
    night_end: getSetting('night_end', '06:30'),
    show_weather: getSetting('show_weather', true),
    show_tomorrow_from: getSetting('show_tomorrow_from', '19:30'),
  };
}

// =====================================================================
//  ADMIN — session Google
// =====================================================================
api.use('/display', display);
api.use(requireAdmin);

api.get('/me', wrap((req) => ({
  email: req.user.email,
  name: req.user.name,
  picture: req.user.picture,
  member_id: req.user.member_id,
  calendarLinked: !!(req.user.refresh_token && req.user.calendar_scope),
  googleConfigured: !!config.googleClientId,
  vapidPublicKey: push.publicKey,
  displayPasswordSet: !!config.displayPassword,
  modules: { meals: meals.mealSettings().enabled },
})));

// ---------- santé (fièvre & médicaments) ----------
api.use('/health', health.router);

// ---------- traitements au long cours & cycle ----------
api.use('/care', care.router);

// ---------- repas & menus ----------
api.use('/meals', meals.router);

// ---------- suivi activité (pas, sport, alcool) ----------
api.use('/activity', activity.router);
api.use('/nutrition', nutrition.router);

// ---------- dépenses (tickets CB, scan OCR, pointage) ----------
api.use('/expenses', expenses.router);
api.use('/budget', budget.router);

api.get('/users', wrap(() => db.prepare('SELECT email, name, picture, member_id, last_login FROM users').all()));
api.put('/users/:email', wrap((req) => {
  const mid = req.body.member_id ? Number(req.body.member_id) : null;
  db.prepare('UPDATE users SET member_id = ? WHERE email = ?').run(mid, req.params.email.toLowerCase());
  return { ok: true };
}));

// ---------- membres ----------
api.get('/members', wrap(() => db.prepare('SELECT * FROM members ORDER BY position, id').all()));
function memberFields(b) {
  const color = str(b.color, 7);
  return {
    name: str(b.name, 40) || bad('Prénom requis'),
    role: b.role === 'parent' ? 'parent' : 'enfant',
    color: COLOR_RE.test(color) ? color : '#7aa2f7',
    avatar: str(b.avatar, 16) || '🙂',
    position: Number(b.position) || 0,
    birthdate: date(b.birthdate),
    weight_kg: weight(b.weight_kg),
    // suivi croissance : par défaut activé pour les enfants
    growth_tracking: b.growth_tracking == null ? (b.role === 'parent' ? 0 : 1) : bool(b.growth_tracking),
  };
}
function weight(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return n > 0 && n < 300 ? Math.round(n * 10) / 10 : bad('Poids invalide');
}
api.post('/members', wrap((req) => {
  const m = memberFields(req.body);
  const r = db.prepare(`INSERT INTO members(name, role, color, avatar, position, birthdate, weight_kg, growth_tracking)
    VALUES (@name,@role,@color,@avatar,@position,@birthdate,@weight_kg,@growth_tracking)`).run(m);
  health.broadcast('members', req.user.email);
  return db.prepare('SELECT * FROM members WHERE id = ?').get(r.lastInsertRowid);
}));
api.put('/members/:id', wrap((req) => {
  const id = Number(req.params.id);
  const cur = db.prepare('SELECT * FROM members WHERE id = ?').get(id) || bad('Membre introuvable');
  // les champs absents de la requête gardent leur valeur (ex. poids non envoyé)
  const m = { ...memberFields({ ...cur, ...req.body }), id };
  db.prepare(`UPDATE members SET name=@name, role=@role, color=@color, avatar=@avatar, position=@position,
    birthdate=@birthdate, weight_kg=@weight_kg, growth_tracking=@growth_tracking WHERE id=@id`).run(m);
  health.broadcast('members', req.user.email);
  return db.prepare('SELECT * FROM members WHERE id = ?').get(m.id);
}));
api.delete('/members/:id', wrap((req) => {
  db.prepare('DELETE FROM members WHERE id = ?').run(Number(req.params.id));
  health.broadcast('members', req.user.email);
  return { ok: true };
}));

// ---------- routines (emploi du temps) ----------
function routineOut(r) {
  const h = hydrate(r);
  h.rule_text = describe(h.rule);
  return h;
}
function routineFields(b) {
  const f = {
    title: str(b.title, 120) || bad('Titre requis'),
    icon: str(b.icon, 16) || '⭐',
    member_ids: JSON.stringify(ids(b.member_ids)),
    start_time: time(b.start_time, true),
    end_time: time(b.end_time),
    rule: JSON.stringify(rule(b.rule)),
    school_only: bool(b.school_only),
    notify: bool(b.notify),
    notify_before: Math.min(240, Math.max(0, Number(b.notify_before) || 0)),
    show_on_display: b.show_on_display === undefined ? 1 : bool(b.show_on_display),
    active: b.active === undefined ? 1 : bool(b.active),
  };
  if (f.end_time && f.end_time <= f.start_time) bad('L\'heure de fin doit être après le début');
  return f;
}
api.get('/routines', wrap(() => db.prepare('SELECT * FROM routines ORDER BY start_time, title').all().map(routineOut)));
api.post('/routines', wrap((req) => {
  const f = routineFields(req.body);
  const r = db.prepare(`INSERT INTO routines(title, icon, member_ids, start_time, end_time, rule, school_only, notify, notify_before, show_on_display, active)
    VALUES (@title,@icon,@member_ids,@start_time,@end_time,@rule,@school_only,@notify,@notify_before,@show_on_display,@active)`).run(f);
  return routineOut(db.prepare('SELECT * FROM routines WHERE id = ?').get(r.lastInsertRowid));
}));
api.put('/routines/:id', wrap((req) => {
  const f = { ...routineFields(req.body), id: Number(req.params.id) };
  db.prepare(`UPDATE routines SET title=@title, icon=@icon, member_ids=@member_ids, start_time=@start_time, end_time=@end_time,
    rule=@rule, school_only=@school_only, notify=@notify, notify_before=@notify_before, show_on_display=@show_on_display, active=@active
    WHERE id=@id`).run(f);
  return routineOut(db.prepare('SELECT * FROM routines WHERE id = ?').get(f.id));
}));
api.delete('/routines/:id', wrap((req) => {
  db.prepare('DELETE FROM routines WHERE id = ?').run(Number(req.params.id));
  return { ok: true };
}));

// ---------- tâches (Kanban) ----------
const STATUSES = ['todo', 'doing', 'done'];
function taskOut(t) {
  const h = hydrate(t);
  h.recurrence_text = h.recurrence ? describe(h.recurrence) : '';
  return h;
}
function taskFields(b, email) {
  const checklist = Array.isArray(b.checklist)
    ? b.checklist.slice(0, 50).map((c) => ({ text: str(c.text, 120), done: !!c.done })).filter((c) => c.text)
    : [];
  return {
    title: str(b.title, 160) || bad('Titre requis'),
    notes: str(b.notes, 4000),
    icon: str(b.icon, 16) || '📌',
    status: STATUSES.includes(b.status) ? b.status : 'todo',
    member_ids: JSON.stringify(ids(b.member_ids)),
    priority: [0, 1, 2].includes(Number(b.priority)) ? Number(b.priority) : 1,
    due_date: date(b.due_date),
    due_time: time(b.due_time),
    recurrence: b.recurrence ? JSON.stringify(rule(b.recurrence)) : null,
    checklist: JSON.stringify(checklist),
    show_on_display: b.show_on_display === undefined ? 1 : bool(b.show_on_display),
    notify: bool(b.notify),
    created_by: email,
  };
}

/** Une tâche récurrente terminée génère la suivante. */
function spawnNext(task) {
  if (!task.recurrence) return null;
  const rec = JSON.parse(task.recurrence);
  const base = task.due_date && task.due_date > toKey(new Date()) ? task.due_date : toKey(new Date());
  const next = nextOccurrence(rec, base);
  if (!next) return null;
  const checklist = JSON.parse(task.checklist || '[]').map((c) => ({ ...c, done: false }));
  const pos = (db.prepare("SELECT MAX(position) AS p FROM tasks WHERE status = 'todo'").get().p || 0) + 1;
  const r = db.prepare(`INSERT INTO tasks(title, notes, icon, status, position, member_ids, priority, due_date, due_time, recurrence, checklist, show_on_display, notify, created_by)
    VALUES (?,?,?,'todo',?,?,?,?,?,?,?,?,?,?)`).run(task.title, task.notes, task.icon, pos, task.member_ids, task.priority,
    next, task.due_time, task.recurrence, JSON.stringify(checklist), task.show_on_display, task.notify, task.created_by);
  return r.lastInsertRowid;
}

api.get('/tasks', wrap((req) => {
  // les tâches terminées depuis plus de 30 jours sont masquées
  const rows = db.prepare(`SELECT * FROM tasks WHERE status != 'done' OR done_at IS NULL OR done_at >= datetime('now', ?)
                           ORDER BY position, id`).all(`-${Number(req.query.doneDays) || 30} days`);
  return rows.map(taskOut);
}));
api.post('/tasks', wrap((req) => {
  const f = taskFields(req.body, req.user.email);
  f.position = (db.prepare('SELECT MIN(position) AS p FROM tasks WHERE status = ?').get(f.status).p || 1) - 1;
  const r = db.prepare(`INSERT INTO tasks(title, notes, icon, status, position, member_ids, priority, due_date, due_time, recurrence, checklist, show_on_display, notify, created_by)
    VALUES (@title,@notes,@icon,@status,@position,@member_ids,@priority,@due_date,@due_time,@recurrence,@checklist,@show_on_display,@notify,@created_by)`).run(f);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(r.lastInsertRowid);
  if (task.status !== 'done') notify.fire('taskNew', req.user.email, task);
  return taskOut(task);
}));
api.put('/tasks/:id', wrap((req) => {
  const id = Number(req.params.id);
  const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) || bad('Tâche introuvable');
  const f = taskFields(req.body, before.created_by);
  let nextId = null;
  const tx = db.transaction(() => {
    db.prepare(`UPDATE tasks SET title=@title, notes=@notes, icon=@icon, status=@status, member_ids=@member_ids, priority=@priority,
      due_date=@due_date, due_time=@due_time, recurrence=@recurrence, checklist=@checklist, show_on_display=@show_on_display, notify=@notify,
      done_at = CASE WHEN @status = 'done' THEN COALESCE(done_at, datetime('now')) ELSE NULL END WHERE id=@id`).run({ ...f, id });
    if (before.status !== 'done' && f.status === 'done') nextId = spawnNext({ ...before, ...f });
  });
  tx();
  const after = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  if (before.status !== 'done' && after.status === 'done') notify.fire('taskDone', req.user.email, after);
  return { ...taskOut(after), next_id: nextId }; // next_id : occurrence suivante créée (pour « Annuler »)
}));
// déplacement par glisser-déposer : { status, ids: [ordre complet de la colonne] }
api.post('/tasks/move', wrap((req) => {
  const status = STATUSES.includes(req.body.status) ? req.body.status : bad('Statut invalide');
  const order = ids(req.body.ids);
  const done = [];
  const tx = db.transaction(() => {
    order.forEach((id, i) => {
      const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
      if (!before) return;
      db.prepare(`UPDATE tasks SET status = ?, position = ?,
        done_at = CASE WHEN ? = 'done' THEN COALESCE(done_at, datetime('now')) ELSE NULL END WHERE id = ?`).run(status, i + 1, status, id);
      if (before.status !== 'done' && status === 'done') { spawnNext(before); done.push(before); }
    });
  });
  tx();
  for (const t of done) notify.fire('taskDone', req.user.email, t);
  return db.prepare('SELECT * FROM tasks ORDER BY position, id').all().map(taskOut);
}));
api.delete('/tasks/:id', wrap((req) => {
  db.prepare('DELETE FROM tasks WHERE id = ?').run(Number(req.params.id));
  return { ok: true };
}));

// ---------- messages pour l'écran ----------
api.get('/messages', wrap(() => db.prepare('SELECT * FROM messages ORDER BY id DESC').all()));
function messageFields(b) {
  return {
    text: str(b.text, 280) || bad('Texte requis'),
    icon: str(b.icon, 16) || '💬',
    start_date: date(b.start_date),
    end_date: date(b.end_date),
  };
}
api.post('/messages', wrap((req) => {
  const r = db.prepare('INSERT INTO messages(text, icon, start_date, end_date) VALUES (@text,@icon,@start_date,@end_date)').run(messageFields(req.body));
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(r.lastInsertRowid);
  notify.fire('message', req.user.email, msg);
  return msg;
}));
api.put('/messages/:id', wrap((req) => {
  db.prepare('UPDATE messages SET text=@text, icon=@icon, start_date=@start_date, end_date=@end_date WHERE id=@id')
    .run({ ...messageFields(req.body), id: Number(req.params.id) });
  return db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(req.params.id));
}));
api.delete('/messages/:id', wrap((req) => {
  db.prepare('DELETE FROM messages WHERE id = ?').run(Number(req.params.id));
  return { ok: true };
}));

// ---------- vacances ----------
api.get('/holidays', wrap(() => listHolidays()));
api.post('/holidays', wrap((req) => {
  const start = date(req.body.start_date) || bad('Date de début requise');
  const end = date(req.body.end_date) || start;
  if (end < start) bad('La fin doit être après le début');
  db.prepare("INSERT INTO holidays(label, start_date, end_date, source) VALUES (?,?,?,'manuel')").run(str(req.body.label, 80) || 'Vacances', start, end);
  return listHolidays();
}));
api.delete('/holidays/:id', wrap((req) => {
  db.prepare('DELETE FROM holidays WHERE id = ?').run(Number(req.params.id));
  return listHolidays();
}));
api.post('/holidays/import', wrap(async () => ({ imported: await importSchoolHolidays(), holidays: listHolidays() })));

// ---------- agenda calculé ----------
api.get('/agenda', wrap((req) => {
  const from = date(req.query.from) || toKey(new Date());
  let to = date(req.query.to) || addDays(from, 6);
  if (to < from) bad('Intervalle invalide');
  if (to > addDays(from, 62)) to = addDays(from, 62);
  return buildAgenda(from, to);
}));

// ---------- Google Agenda ----------
api.get('/calendars', wrap(async (req) => {
  const local = db.prepare('SELECT * FROM calendars ORDER BY email, summary').all().map(hydrate);
  let error = null;
  if (req.query.refresh && req.user.refresh_token) {
    try { await gcal.listCalendars(req.user.email); } catch (e) { error = e.message; }
    return { calendars: db.prepare('SELECT * FROM calendars ORDER BY email, summary').all().map(hydrate), error };
  }
  return { calendars: local, error };
}));
api.put('/calendars', wrap(async (req) => {
  const b = req.body;
  const color = COLOR_RE.test(b.color) ? b.color : '#bb9af7';
  db.prepare('UPDATE calendars SET enabled = ?, show_on_display = ?, member_id = ?, color = ? WHERE id = ? AND email = ?')
    .run(bool(b.enabled), bool(b.show_on_display), b.member_id ? Number(b.member_id) : null, color, String(b.id), String(b.email));
  const cal = db.prepare('SELECT * FROM calendars WHERE id = ? AND email = ?').get(String(b.id), String(b.email));
  if (cal && cal.enabled) await gcal.syncCalendar(cal).catch((e) => console.error('[gcal]', e.message));
  if (cal && !cal.enabled) db.prepare('DELETE FROM events WHERE calendar_id = ? AND email = ?').run(cal.id, cal.email);
  return hydrate(cal);
}));
api.post('/calendars/sync', wrap(async () => ({ result: await gcal.syncAll() })));

// ---------- notifications ----------
api.use('/notifications', notify.router);
api.post('/push/subscribe', wrap((req) => {
  push.saveSubscription(req.user.email, req.body, req.get('user-agent'));
  return { ok: true };
}));
api.post('/push/unsubscribe', wrap((req) => {
  if (req.body.endpoint) push.removeSubscription(String(req.body.endpoint));
  return { ok: true };
}));
api.post('/push/test', wrap(async (req) => {
  const sent = await push.sendTo(req.user.email, { title: '🔔 Test réussi', body: 'Les rappels arriveront sur cet appareil.', url: '/#/' });
  return { sent };
}));
api.get('/push/devices', wrap((req) => db.prepare('SELECT endpoint, user_agent, created_at FROM push_subscriptions WHERE email = ?').all(req.user.email)));

// ---------- réglages ----------
api.get('/settings', wrap(() => ({ ...displaySettings(), morning_digest: getSetting('morning_digest', '07:00') })));
api.put('/settings', wrap((req) => {
  const b = req.body;
  if ('title' in b) setSetting('display_title', str(b.title, 60) || 'Notre maison');
  if ('night_start' in b) setSetting('night_start', time(b.night_start));
  if ('night_end' in b) setSetting('night_end', time(b.night_end));
  if ('show_tomorrow_from' in b) setSetting('show_tomorrow_from', time(b.show_tomorrow_from));
  if ('morning_digest' in b) setSetting('morning_digest', time(b.morning_digest));
  if ('show_weather' in b) setSetting('show_weather', !!b.show_weather);
  return { ...displaySettings(), morning_digest: getSetting('morning_digest', '07:00') };
}));

module.exports = api;
