'use strict';
const { db } = require('./db');
const config = require('./config');
const { toKey, addDays } = require('./recurrence');

// ---------- jours fériés français (calculés) ----------
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return toKey(new Date(year, month - 1, day, 12));
}

const ferieCache = new Map();
function publicHolidays(year) {
  if (ferieCache.has(year)) return ferieCache.get(year);
  const e = easter(year);
  const map = {
    [`${year}-01-01`]: 'Jour de l\'an',
    [addDays(e, 1)]: 'Lundi de Pâques',
    [`${year}-05-01`]: 'Fête du travail',
    [`${year}-05-08`]: 'Victoire 1945',
    [addDays(e, 39)]: 'Ascension',
    [addDays(e, 50)]: 'Lundi de Pentecôte',
    [`${year}-07-14`]: 'Fête nationale',
    [`${year}-08-15`]: 'Assomption',
    [`${year}-11-01`]: 'Toussaint',
    [`${year}-11-11`]: 'Armistice',
    [`${year}-12-25`]: 'Noël',
  };
  ferieCache.set(year, map);
  return map;
}

function publicHolidayName(key) {
  return publicHolidays(Number(key.slice(0, 4)))[key] || null;
}

// ---------- vacances scolaires ----------
function listHolidays() {
  return db.prepare('SELECT * FROM holidays ORDER BY start_date').all();
}

function isSchoolOff(key, holidays = listHolidays()) {
  if (publicHolidayName(key)) return true;
  return holidays.some((h) => key >= h.start_date && key <= h.end_date);
}

/**
 * Import depuis l'open data de l'Éducation nationale (académie de Clermont-Ferrand par défaut).
 * D'après la doc : « le départ en vacances a lieu après la classe des jours indiqués, et la reprise
 * s'effectue le matin des jours indiqués ». Ex. Noël 2025 : 2025-12-20T23:00 → 2026-01-05T23:00
 * ⇒ vacances du 21/12 au 04/01 inclus.
 */
async function importSchoolHolidays() {
  const where = `location="${config.holidayLocation}" AND end_date>="${toKey(new Date())}"`;
  const url = 'https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-en-calendrier-scolaire/records'
    + `?where=${encodeURIComponent(where)}&order_by=start_date&limit=50`;
  const r = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`API Éducation nationale : HTTP ${r.status}`);
  const data = await r.json();
  const rows = (data.results || []).filter((x) => x.population !== 'Enseignants');
  const seen = new Set();
  const ins = db.prepare("INSERT INTO holidays(label, start_date, end_date, source) VALUES (?,?,?,'import')");
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM holidays WHERE source = 'import'").run();
    for (const x of rows) {
      // la partie date est le « jour indiqué » : départ après la classe ce jour-là, reprise le matin du jour de fin
      const start = addDays(String(x.start_date).slice(0, 10), 1);
      const end = addDays(String(x.end_date).slice(0, 10), -1);
      const k = `${x.description}|${start}`;
      if (seen.has(k) || end < start) continue;
      seen.add(k);
      ins.run(x.description, start, end);
    }
  });
  tx();
  return seen.size;
}

module.exports = { publicHolidayName, isSchoolOff, listHolidays, importSchoolHolidays };
