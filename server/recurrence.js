'use strict';
/**
 * Moteur de récurrence (dates locales, format YYYY-MM-DD).
 *
 * Règles supportées :
 *  { type: 'daily' }                                         tous les jours
 *  { type: 'weekly', days: [1,3], interval?: 2, anchor?: 'YYYY-MM-DD' }
 *        jours de semaine (0 = dimanche … 6 = samedi), une semaine sur `interval`
 *        à partir de la semaine contenant `anchor`
 *  { type: 'monthly_nth', weekday: 1, nths: [1,3] }          1er et 3e lundi (nth -1 = dernier)
 *  { type: 'monthly_day', day: 15 }                          le 15 de chaque mois
 *  { type: 'every_n_days', interval: 3, anchor: 'YYYY-MM-DD' }
 *  { type: 'once', date: 'YYYY-MM-DD' }
 * Champs communs optionnels : from / until (YYYY-MM-DD, inclus)
 */

const DAY_MS = 86400000;

function pad(n) { return String(n).padStart(2, '0'); }

function toKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// midi local pour éviter tout souci de changement d'heure
function fromKey(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0, 0);
}

function addDays(key, n) {
  const d = fromKey(key);
  d.setDate(d.getDate() + n);
  return toKey(d);
}

function daysBetween(aKey, bKey) {
  return Math.round((fromKey(bKey) - fromKey(aKey)) / DAY_MS);
}

function mondayOf(key) {
  const d = fromKey(key);
  const dow = (d.getDay() + 6) % 7; // 0 = lundi
  d.setDate(d.getDate() - dow);
  return toKey(d);
}

function isInHolidays(key, holidays) {
  if (!holidays || !holidays.length) return false;
  return holidays.some((h) => key >= h.start_date && key <= h.end_date);
}

function occursOn(rule, key) {
  if (!rule || !rule.type) return false;
  if (rule.from && key < rule.from) return false;
  if (rule.until && key > rule.until) return false;
  const d = fromKey(key);
  const dow = d.getDay();

  switch (rule.type) {
    case 'daily':
      return true;
    case 'weekly': {
      if (!Array.isArray(rule.days) || !rule.days.includes(dow)) return false;
      const interval = Math.max(1, Number(rule.interval) || 1);
      if (interval === 1) return true;
      const anchor = mondayOf(rule.anchor || key);
      const weeks = Math.round(daysBetween(anchor, mondayOf(key)) / 7);
      return ((weeks % interval) + interval) % interval === 0;
    }
    case 'monthly_nth': {
      if (dow !== Number(rule.weekday)) return false;
      const nth = Math.ceil(d.getDate() / 7);
      const next = new Date(d); next.setDate(d.getDate() + 7);
      const isLast = next.getMonth() !== d.getMonth();
      const nths = (rule.nths || []).map(Number);
      return nths.includes(nth) || (isLast && nths.includes(-1));
    }
    case 'monthly_day': {
      const day = Number(rule.day);
      const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      // le 31 tombe le dernier jour des mois plus courts
      return d.getDate() === Math.min(day, lastDay);
    }
    case 'every_n_days': {
      const interval = Math.max(1, Number(rule.interval) || 1);
      const diff = daysBetween(rule.anchor || key, key);
      return diff >= 0 && diff % interval === 0;
    }
    case 'once':
      return rule.date === key;
    default:
      return false;
  }
}

/** Prochaine date (strictement après `afterKey`) correspondant à la règle. */
function nextOccurrence(rule, afterKey, maxDays = 800) {
  let key = afterKey;
  for (let i = 0; i < maxDays; i++) {
    key = addDays(key, 1);
    if (occursOn(rule, key)) return key;
  }
  return null;
}

const DOW_FR = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
const DOW_FR_LONG = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

/** Description lisible en français. */
function describe(rule) {
  if (!rule) return '';
  switch (rule.type) {
    case 'daily': return 'Tous les jours';
    case 'weekly': {
      const days = [...(rule.days || [])].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      let txt;
      if (days.length === 7) txt = 'Tous les jours';
      else if (days.join() === '1,2,3,4,5') txt = 'Du lundi au vendredi';
      else if (days.join() === '6,0') txt = 'Le week-end';
      else txt = days.map((x) => DOW_FR[x]).join(' ');
      const interval = Number(rule.interval) || 1;
      return interval > 1 ? `${txt} · 1 semaine sur ${interval}` : txt;
    }
    case 'monthly_nth': {
      const label = (n) => (n === -1 ? 'dernier' : n === 1 ? '1er' : `${n}e`);
      const nths = (rule.nths || []).map(Number);
      const list = nths.map(label);
      const joined = list.length > 1 ? `${list.slice(0, -1).join(', ')} et ${list[list.length - 1]}` : list[0];
      return `${joined} ${DOW_FR_LONG[rule.weekday]} du mois`;
    }
    case 'monthly_day': return `Le ${rule.day} de chaque mois`;
    case 'every_n_days': return `Tous les ${rule.interval} jours`;
    case 'once': return `Le ${fromKey(rule.date).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })}`;
    default: return '';
  }
}

module.exports = { occursOn, nextOccurrence, describe, toKey, fromKey, addDays, daysBetween, mondayOf, isInHolidays, pad };
