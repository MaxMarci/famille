'use strict';
const { db } = require('./db');
const config = require('./config');
const { oauthClient } = require('./auth');
const { toKey, addDays } = require('./recurrence');

const API = 'https://www.googleapis.com/calendar/v3';

async function accessTokenFor(email) {
  const u = db.prepare('SELECT refresh_token FROM users WHERE email = ?').get(email);
  if (!u || !u.refresh_token) throw new Error('Agenda Google non autorisé pour ce compte');
  const client = oauthClient();
  client.setCredentials({ refresh_token: u.refresh_token });
  const { token } = await client.getAccessToken();
  return token;
}

async function gget(email, path) {
  const token = await accessTokenFor(email);
  const r = await fetch(`${API}${path}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) });
  if (r.status === 401 || r.status === 403) {
    const body = await r.text();
    if (/invalid_grant|insufficient/i.test(body)) {
      db.prepare('UPDATE users SET calendar_scope = 0 WHERE email = ?').run(email);
    }
    throw new Error(`Google Agenda : accès refusé (${r.status})`);
  }
  if (!r.ok) throw new Error(`Google Agenda : HTTP ${r.status}`);
  return r.json();
}

/** Liste des agendas du compte Google, fusionnée avec la config locale. */
async function listCalendars(email) {
  const data = await gget(email, '/users/me/calendarList?minAccessRole=reader');
  const upsert = db.prepare(`INSERT INTO calendars(id, email, summary, color) VALUES (?,?,?,?)
    ON CONFLICT(id, email) DO UPDATE SET summary = excluded.summary`);
  for (const c of data.items || []) upsert.run(c.id, email, c.summaryOverride || c.summary || c.id, c.backgroundColor || '#bb9af7');
  return db.prepare('SELECT * FROM calendars WHERE email = ? ORDER BY summary').all(email);
}

async function syncCalendar(cal) {
  const from = addDays(toKey(new Date()), -7);
  const to = addDays(toKey(new Date()), 60);
  const params = new URLSearchParams({
    timeMin: new Date(`${from}T00:00:00`).toISOString(),
    timeMax: new Date(`${to}T23:59:59`).toISOString(),
    singleEvents: 'true',
    orderBy: 'startTime',
    maxResults: '2500',
    timeZone: 'Europe/Paris',
  });
  const data = await gget(cal.email, `/calendars/${encodeURIComponent(cal.id)}/events?${params}`);
  const ins = db.prepare(`INSERT OR REPLACE INTO events(uid, calendar_id, email, title, location, start, end, all_day)
                          VALUES (?,?,?,?,?,?,?,?)`);
  const tx = db.transaction((items) => {
    db.prepare('DELETE FROM events WHERE calendar_id = ? AND email = ?').run(cal.id, cal.email);
    for (const e of items) {
      if (e.status === 'cancelled') continue;
      const allDay = !!(e.start && e.start.date);
      const start = allDay ? e.start.date : new Date(e.start.dateTime).toISOString();
      const end = allDay ? (e.end && e.end.date) : (e.end && e.end.dateTime ? new Date(e.end.dateTime).toISOString() : null);
      ins.run(`${cal.id}|${cal.email}|${e.id}`, cal.id, cal.email, e.summary || '(sans titre)', e.location || null, start, end, allDay ? 1 : 0);
    }
    db.prepare("UPDATE calendars SET last_sync = datetime('now') WHERE id = ? AND email = ?").run(cal.id, cal.email);
  });
  tx(data.items || []);
  return (data.items || []).length;
}

async function syncAll() {
  const cals = db.prepare(`SELECT c.* FROM calendars c JOIN users u ON u.email = c.email
                           WHERE c.enabled = 1 AND u.refresh_token IS NOT NULL`).all();
  const result = [];
  for (const c of cals) {
    try {
      result.push({ calendar: c.summary, events: await syncCalendar(c) });
    } catch (e) {
      console.error(`[gcal] ${c.summary}: ${e.message}`);
      result.push({ calendar: c.summary, error: e.message });
    }
  }
  // nettoie les événements d'agendas désactivés
  db.prepare(`DELETE FROM events WHERE NOT EXISTS (
      SELECT 1 FROM calendars c WHERE c.id = events.calendar_id AND c.email = events.email AND c.enabled = 1)`).run();
  return result;
}

function startCalendarSync() {
  if (!config.googleClientId) return;
  const run = () => syncAll().catch((e) => console.error('[gcal]', e.message));
  setTimeout(run, 5000);
  setInterval(run, config.calendarSyncMinutes * 60000).unref();
}

module.exports = { listCalendars, syncAll, syncCalendar, startCalendarSync };
