'use strict';
/*
 * Lecture des classeurs de comptes « Compte joint AAAA » et « Suivi Livrets AAAA ».
 * Les blocs sont repérés par leurs titres (et non par leur position) : les lignes bougent d'un mois à l'autre.
 */
const PARSER_VERSION = 1; // à augmenter quand la lecture change : les fichiers sont alors relus

const MONTHS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const norm = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const label = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const num = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : null);
const sum = (list, f) => Math.round(list.reduce((a, x) => a + (f(x) || 0), 0) * 100) / 100;

/** Date Excel (nombre de jours) ou texte « jj/mm/aaaa » → AAAA-MM-JJ, sinon null. */
function toDay(v) {
  let d = null;
  if (typeof v === 'number') d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
  else {
    const m = String(v ?? '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (m) { d = new Date(Date.UTC(+m[3], m[2] - 1, +m[1])); if (d.getUTCDate() !== +m[1]) return null; }
  }
  if (!d || Number.isNaN(d.getTime()) || d.getUTCFullYear() < 2000 || d.getUTCFullYear() > 2100) return null;
  return d.toISOString().slice(0, 10);
}

/** « Compte joint 2026 » → { kind: 'joint', year: 2026 } ; null pour tout autre fichier. */
function fileKind(name) {
  const m = norm(name).match(/^(compte joint|suivi livrets?) (20\d\d)(\.xlsx)?$/);
  return m ? { kind: m[1] === 'compte joint' ? 'joint' : 'livrets', year: Number(m[2]) } : null;
}

const SECTIONS = {
  resources: ['B', 'C', 'D', 'ressources disponibles'],
  debts: ['B', 'C', 'D', 'credits/dettes'],
  fixed: ['B', 'C', 'D', 'depenses fixes'],
  savings: ['F', 'G', 'H', 'epargne'],
  variable: ['F', 'G', 'H', 'depenses variables'],
};

/** Bloc « titre | Prévu | Réel » jusqu'à sa ligne TOTAL. */
function section(ws, [col, plan, real, title]) {
  let r = 1;
  while (r <= ws.lastRow && !(norm(ws.cell(`${col}${r}`)) === title && norm(ws.cell(`${plan}${r}`)) === 'prevu')) r += 1;
  if (r > ws.lastRow) return null;
  const lines = [];
  for (r += 1; r <= ws.lastRow; r += 1) {
    const name = label(ws.cell(`${col}${r}`));
    const planned = num(ws.cell(`${plan}${r}`)); const actual = num(ws.cell(`${real}${r}`));
    if (norm(name).startsWith('total')) return { lines, planned: planned ?? sum(lines, (l) => l.planned), actual: actual ?? sum(lines, (l) => l.actual) };
    if (name) lines.push({ label: name, planned, actual });
  }
  return { lines, planned: sum(lines, (l) => l.planned), actual: sum(lines, (l) => l.actual) };
}

function findRow(ws, col, test) {
  for (let r = 1; r <= ws.lastRow; r += 1) if (test(norm(ws.cell(`${col}${r}`)), r)) return r;
  return null;
}

function parseMonth(ws, year, month) {
  const warnings = [];
  const out = { key: `${year}-${String(month).padStart(2, '0')}`, year, month };
  for (const [k, def] of Object.entries(SECTIONS)) out[k] = section(ws, def) || { lines: [], planned: 0, actual: 0 };
  if (!out.variable.lines.length) return null; // onglet qui n'est pas un budget

  const left = findRow(ws, 'F', (v) => v === 'reste (e-d)');
  out.left = { planned: left && num(ws.cell(`G${left}`)), actual: left && num(ws.cell(`H${left}`)) };
  const bank = findRow(ws, 'F', (v) => v === 'banque');
  out.bank = bank && num(ws.cell(`G${bank}`));

  // dépenses variables : Date | Catégorie | Désignation | Coût
  out.tx = [];
  const add = (r, day, category, name, amount) => {
    if (amount == null) return;
    const d = toDay(day);
    if (!d && amount !== 0) warnings.push(`Ligne ${r} : date ${day == null ? 'absente' : `illisible (${label(day)})`} pour « ${name || category} »`);
    out.tx.push({ row: r, day: d, category, label: name, amount });
  };
  const head = findRow(ws, 'J', (v, r) => v === 'date' && norm(ws.cell(`K${r}`)).startsWith('categorie'));
  for (let r = (head || ws.lastRow) + 1; r <= ws.lastRow; r += 1) {
    add(r, ws.cell(`J${r}`), label(ws.cell(`K${r}`)), label(ws.cell(`L${r}`)), num(ws.cell(`M${r}`)));
  }
  // carte Insignis : petit tableau à part, ajouté à la ligne « Insignis »
  const ins = findRow(ws, 'O', (v, r) => v === 'insignis' && norm(ws.cell(`O${r + 1}`)) === 'date');
  for (let r = (ins || ws.lastRow) + 2; r <= ws.lastRow && norm(ws.cell(`O${r}`)) !== 'total'; r += 1) {
    add(r, ws.cell(`O${r}`), 'Insignis', label(ws.cell(`P${r}`)), num(ws.cell(`Q${r}`)));
  }

  // contrôle : le total de chaque ligne du fichier doit correspondre à la liste des dépenses
  const known = new Set(out.variable.lines.map((l) => norm(l.label)));
  for (const l of out.variable.lines) {
    const listed = sum(out.tx.filter((t) => norm(t.category) === norm(l.label)), (t) => t.amount);
    if (Math.abs(listed - (l.actual || 0)) > 0.02) warnings.push(`« ${l.label} » : le fichier compte ${eur(l.actual || 0)}, la liste des dépenses donne ${eur(listed)}`);
  }
  for (const t of out.tx) if (t.amount && !known.has(norm(t.category))) warnings.push(`Ligne ${t.row} : « ${t.label || '?'} » (${eur(t.amount)}) n'est dans aucune ligne du budget`);
  out.warnings = warnings;
  return out;
}
const eur = (n) => `${n.toFixed(2).replace('.', ',')} €`;

function parseJoint(sheets, year) {
  const months = [];
  for (const ws of sheets) {
    const i = MONTHS.indexOf(norm(ws.name));
    const m = i >= 0 ? parseMonth(ws, year, i + 1) : null;
    if (m) months.push(m);
  }
  return { months: months.sort((a, b) => a.month - b.month) };
}

const COLS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

function parseLivrets(sheets) {
  // onglet « Livrets » : Epargne | Livret | Somme
  const recap = [];
  const main = sheets.find((s) => norm(s.name) === 'livrets');
  const top = main && findRow(main, 'D', (v) => v === 'somme');
  for (let r = (top || 0) + 1; top && r <= main.lastRow; r += 1) {
    const name = label(main.cell(`B${r}`)); const book = label(main.cell(`C${r}`));
    if (name && book) recap.push({ label: name, book, balance: num(main.cell(`D${r}`)) || 0 });
  }
  const accounts = [];
  for (const ws of sheets) {
    if (ws === main) continue;
    const found = [];
    let envelopes = [];
    for (let r = 1; r <= Math.min(ws.lastRow, 40); r += 1) {
      for (let c = 0; c + 3 < COLS.length; c += 1) {
        const h = [0, 1, 2, 3].map((i) => norm(ws.cell(`${COLS[c + i]}${r}`))).join('|');
        const at = (i, row) => ws.cell(`${COLS[c + i]}${row}`);
        if (h === 'date|mouvement|objet|total') {
          const moves = [];
          let last = null;
          for (let q = r + 1; q <= ws.lastRow; q += 1) {
            const amount = num(at(1, q)); const balance = num(at(3, q)); const name = label(at(2, q));
            if (amount == null && norm(name) !== 'solde') continue;
            if (balance != null) last = balance;
            moves.push({ day: toDay(at(0, q)), amount, label: name, balance });
          }
          found.push({ title: norm(at(0, r - 1)), moves, last });
        } else if (h === 'categorie|montant prevu|depense|reste') {
          envelopes = [];
          for (let q = r + 1; q <= ws.lastRow && norm(at(0, q)) && norm(at(0, q)) !== 'total'; q += 1) {
            const planned = num(at(1, q)); const actual = num(at(2, q));
            if (planned != null || actual != null) envelopes.push({ label: label(at(0, q)), planned, actual });
          }
        }
      }
    }
    for (const f of found) {
      const row = recap.find((a) => f.title.includes(norm(a.book)) && (recap.filter((b) => norm(b.book) === norm(a.book)).length === 1 || f.title.includes(norm(a.label))));
      accounts.push({ label: row ? row.label : label(ws.name), book: row ? row.book : '', balance: row ? row.balance : f.last || 0, moves: f.moves, envelopes: found.length === 1 ? envelopes : [] });
    }
  }
  // même ordre que l'onglet récapitulatif
  const rank = (a) => { const i = recap.findIndex((r) => r.label === a.label); return i < 0 ? 99 : i; };
  accounts.sort((a, b) => rank(a) - rank(b));
  return { accounts, total: sum(accounts, (a) => a.balance), started: accounts.some((a) => a.balance || a.moves.some((m) => m.amount)) };
}

module.exports = { PARSER_VERSION, MONTHS, norm, sum, toDay, fileKind, parseJoint, parseLivrets };
