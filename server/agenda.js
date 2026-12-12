'use strict';
const { db, hydrate } = require('./db');
const { occursOn, toKey, addDays, pad } = require('./recurrence');
const { isSchoolOff, listHolidays, publicHolidayName } = require('./holidays');

function hhmm(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/**
 * Construit l'agenda jour par jour entre fromKey et toKey (inclus).
 * opts.display : ne garde que ce qui doit s'afficher sur la tablette
 * Retour : { 'YYYY-MM-DD': { date, holiday, schoolOff, items: [...] } }
 */
function buildAgenda(fromKey, toKey_, opts = {}) {
  const routines = db.prepare('SELECT * FROM routines WHERE active = 1').all().map(hydrate);
  const holidays = listHolidays();
  const calendars = db.prepare('SELECT * FROM calendars WHERE enabled = 1').all().map(hydrate);
  const calMap = new Map(calendars.map((c) => [`${c.id}|${c.email}`, c]));

  const days = {};
  let key = fromKey;
  let guard = 0;
  while (key <= toKey_ && guard++ < 400) {
    const off = isSchoolOff(key, holidays);
    const hol = holidays.find((h) => key >= h.start_date && key <= h.end_date);
    days[key] = { date: key, holiday: publicHolidayName(key) || (hol ? hol.label : null), schoolOff: off, items: [] };
    for (const r of routines) {
      if (opts.display && !r.show_on_display) continue;
      if (r.school_only && off) continue;
      if (!occursOn(r.rule, key)) continue;
      days[key].items.push({
        key: `r${r.id}`,
        kind: 'routine',
        id: r.id,
        title: r.title,
        icon: r.icon,
        member_ids: r.member_ids,
        start: r.start_time,
        end: r.end_time,
        all_day: false,
        notify: r.notify,
        notify_before: r.notify_before,
      });
    }
    key = addDays(key, 1);
  }

  // Événements Google
  const evs = db.prepare('SELECT * FROM events WHERE start <= ? AND (end >= ? OR end IS NULL) ORDER BY start')
    .all(`${addDays(toKey_, 1)}~`, addDays(fromKey, -1)).map(hydrate); // marge d'un jour (fuseaux), filtrée ensuite
  for (const e of evs) {
    const cal = calMap.get(`${e.calendar_id}|${e.email}`);
    if (!cal) continue;
    if (opts.display && !cal.show_on_display) continue;
    const base = {
      kind: 'event',
      id: e.uid,
      title: e.title,
      icon: '📅',
      color: cal.color,
      member_ids: cal.member_id ? [cal.member_id] : [],
      location: e.location,
    };
    if (e.all_day) {
      // end exclusif chez Google
      let d = e.start;
      while (d < (e.end || addDays(e.start, 1))) {
        if (days[d]) days[d].items.push({ ...base, key: `e${e.uid}|${d}`, start: null, end: null, all_day: true });
        d = addDays(d, 1);
      }
    } else {
      const s = new Date(e.start);
      const en = e.end ? new Date(e.end) : null;
      const d = toKey(s);
      if (days[d]) {
        const sameDay = en && toKey(en) === d;
        days[d].items.push({ ...base, key: `e${e.uid}`, start: hhmm(s), end: en ? (sameDay ? hhmm(en) : '23:59') : null, all_day: false });
      }
    }
  }

  // Tâches avec échéance
  const tasks = db.prepare("SELECT * FROM tasks WHERE status != 'done' AND due_date IS NOT NULL AND due_date <= ?")
    .all(toKey_).map(hydrate);
  const today = toKey(new Date());
  for (const t of tasks) {
    if (opts.display && !t.show_on_display) continue;
    // une tâche en retard apparaît aujourd'hui
    const d = t.due_date < today && days[today] ? today : t.due_date;
    if (!days[d]) continue;
    days[d].items.push({
      key: `t${t.id}`,
      kind: 'task',
      id: t.id,
      title: t.title,
      icon: t.icon,
      member_ids: t.member_ids,
      start: t.due_time || null,
      end: null,
      all_day: !t.due_time,
      late: t.due_date < today,
      status: t.status,
    });
  }

  // Repas (module Repas, si « afficher dans le planning » est coché) — pas sur la tablette, qui a son propre bandeau
  if (!opts.display) {
    for (const m of require('./meals').agendaItems(fromKey, toKey_)) if (days[m.date]) days[m.date].items.push(m.item);
  }

  // Coches de la tablette
  const checks = db.prepare('SELECT date, item_key FROM checks WHERE date BETWEEN ? AND ?').all(fromKey, toKey_);
  const checked = new Set(checks.map((c) => `${c.date}|${c.item_key}`));

  for (const d of Object.values(days)) {
    for (const it of d.items) it.checked = checked.has(`${d.date}|${it.key}`);
    d.items.sort((a, b) => {
      if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
      return (a.start || '').localeCompare(b.start || '') || a.title.localeCompare(b.title);
    });
  }
  return days;
}

module.exports = { buildAgenda };
