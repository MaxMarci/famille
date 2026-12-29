'use strict';
/* Bilans personnalisables : calcul pur à partir des mois lus dans les fichiers de comptes. */
const { norm, sum } = require('./budget-parse');

const SECTIONS = {
  variable: ['variable'], fixed: ['fixed'], savings: ['savings'], resources: ['resources'], debts: ['debts'],
  spending: ['variable', 'fixed', 'debts'], // tout ce qui sort, hors épargne
};
const PERIODS = ['month', 'last3', 'last6', 'last12', 'year', 'custom'];
const GROUPS = ['category', 'month', 'merchant'];
const KEY_RE = /^20\d\d-(0[1-9]|1[0-2])$/;

const shift = (key, n) => {
  const t = Number(key.slice(0, 4)) * 12 + Number(key.slice(5)) - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
const span = (from, to) => { const out = []; for (let k = from; k <= to && out.length < 120; k = shift(k, 1)) out.push(k); return out; };

/** Vérifie et complète un bilan reçu du navigateur. Lève une erreur lisible si invalide. */
function cleanReport(b = {}) {
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  const title = String(b.title ?? '').trim().slice(0, 80);
  if (!title) throw new Error('Donnez un nom au bilan');
  const r = {
    title,
    period: pick(b.period, PERIODS, 'year'),
    section: pick(b.section, Object.keys(SECTIONS), 'variable'),
    group: pick(b.group, GROUPS, 'category'),
    categories: [...new Set((Array.isArray(b.categories) ? b.categories : []).map(norm).filter(Boolean))].slice(0, 60),
    compare: !!b.compare,
  };
  if (r.period === 'custom') {
    if (!KEY_RE.test(b.from) || !KEY_RE.test(b.to)) throw new Error('Choisissez le premier et le dernier mois');
    if (b.from > b.to) throw new Error('Le premier mois doit précéder le dernier');
    r.from = b.from; r.to = b.to;
  }
  if (r.group === 'merchant' && r.section !== 'variable') throw new Error('Le détail par commerçant n\'existe que pour les dépenses variables');
  return r;
}

function periodKeys(r, current) {
  if (r.period === 'custom') return span(r.from, r.to);
  if (r.period === 'month') return [current];
  if (r.period === 'year') return span(`${current.slice(0, 4)}-01`, current);
  return span(shift(current, 1 - Number(r.period.slice(4))), current);
}

function collect(r, months) {
  const rows = new Map();
  const keep = (c) => !r.categories.length || r.categories.includes(norm(c));
  const add = (key, label, actual, planned, n = 1) => {
    const x = rows.get(key) || { key, label, actual: 0, planned: 0, count: 0 };
    x.actual += actual || 0; x.planned += planned || 0; x.count += n;
    rows.set(key, x);
  };
  for (const m of months) {
    if (r.group === 'month') add(m.key, m.key, 0, 0, 0); // un mois sans dépense reste visible
    if (r.group === 'merchant') {
      for (const t of m.tx) if (t.amount && keep(t.category)) add(norm(t.label) || '?', t.label || 'Sans désignation', t.amount, 0);
      continue;
    }
    for (const s of SECTIONS[r.section]) {
      for (const l of m[s].lines) {
        if (!keep(l.label) || (!l.actual && !l.planned)) continue;
        if (r.group === 'month') add(m.key, m.key, l.actual, l.planned);
        else add(norm(l.label), l.label, l.actual, l.planned);
      }
    }
  }
  const list = [...rows.values()].map((x) => ({ ...x, actual: Math.round(x.actual * 100) / 100, planned: Math.round(x.planned * 100) / 100 }));
  return r.group === 'month' ? list.sort((a, b) => (a.key < b.key ? -1 : 1)) : list.sort((a, b) => b.actual - a.actual);
}

function runReport(r, allMonths, current) {
  const by = new Map(allMonths.map((m) => [m.key, m]));
  const keys = periodKeys(r, current);
  const months = keys.map((k) => by.get(k)).filter(Boolean);
  const rows = collect(r, months);
  const out = {
    rows, months: months.map((m) => m.key), missing: keys.filter((k) => !by.has(k)).length,
    total: sum(rows, (x) => x.actual), planned: r.group === 'merchant' ? null : sum(rows, (x) => x.planned), previous: null,
  };
  if (r.compare && months.length) {
    // même durée, juste avant ; seulement si tous ces mois existent, sinon la comparaison serait fausse
    const prev = keys.map((k) => by.get(shift(k, -keys.length)));
    if (prev.every(Boolean) && !out.missing) {
      const before = collect(r, prev);
      out.previous = { months: prev.map((m) => m.key), total: sum(before, (x) => x.actual) };
      if (r.group !== 'month') {
        const old = new Map(before.map((x) => [x.key, x.actual]));
        for (const x of rows) x.previous = old.get(x.key) ?? 0;
      }
    }
  }
  return out;
}

const DEFAULT_REPORTS = [
  { title: 'Où part l\'argent cette année', period: 'year', section: 'variable', group: 'category' },
  { title: 'Toutes les dépenses, mois par mois', period: 'year', section: 'spending', group: 'month' },
  { title: 'Alimentation et restaurant', period: 'last6', section: 'variable', group: 'month', categories: ['alimentation', 'restaurant'], compare: true },
  { title: 'Chez qui on dépense le plus', period: 'last3', section: 'variable', group: 'merchant' },
];

module.exports = { cleanReport, runReport, periodKeys, shift, DEFAULT_REPORTS };
