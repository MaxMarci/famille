'use strict';
/* Classeurs de comptes fictifs, avec la même disposition que les vrais (aucune donnée réelle). */
const { zipSync, strToU8 } = require('fflate');

const x = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const serial = (d) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 86400000);
/** { 'Onglet': { B2: valeur } } → .xlsx */
function workbook(sheets) {
  const names = Object.keys(sheets); const strings = [];
  const files = {
    'xl/workbook.xml': `<workbook><sheets>${names.map((n, i) => `<sheet name="${x(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${names.map((n, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
  };
  names.forEach((n, i) => {
    const cells = Object.entries(sheets[n]).map(([ref, v]) => {
      if (v && v.error) return `<c r="${ref}" t="e"><f>X</f><v>${v.error}</v></c>`;
      if (typeof v === 'number') return `<c r="${ref}" s="1"><v>${v}</v></c>`;
      return `<c r="${ref}" t="s"><v>${strings.push(v) - 1}</v></c>`;
    });
    files[`xl/worksheets/sheet${i + 1}.xml`] = `<worksheet><sheetData><row><c r="A1" s="4"/>${cells.join('')}</row></sheetData></worksheet>`;
  });
  files['xl/sharedStrings.xml'] = `<sst>${strings.map((s) => `<si><t xml:space="preserve">${x(s)}</t></si>`).join('')}</sst>`;
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))));
}

/** Onglet mensuel. `shift` décale les blocs, comme dans la réalité d'un mois à l'autre. */
function month({ variable, tx = [], fixed = [['Mutuelle', 60, 60], ['Énergie', 120, null]], shift = 0, insignis = [], bank = 500 }) {
  const c = {};
  const block = (cols, r, title, lines, total) => {
    [title, 'Prévu ', 'Réel'].forEach((v, i) => { c[cols[i] + r] = v; });
    const sum = (i) => lines.reduce((a, l) => a + (l[i] || 0), 0);
    lines.forEach((l) => { r += 1; l.forEach((v, i) => { if (v != null) c[cols[i] + r] = v; }); });
    r += 2; [total, sum(1), sum(2)].forEach((v, i) => { c[cols[i] + r] = v; });
    return r;
  };
  let r = block('BCD', 5, 'Ressources disponibles', [['Salaires', 3000, 3000], ['CAF', 250, 250]], 'TOTAL  A');
  r = block('BCD', r + 2 + shift, 'Crédits/Dettes', [['Banque', 700, 700]], 'TOTAL B');
  block('BCD', r + 3, 'Dépenses fixes', fixed, 'TOTAL C');
  r = block('FGH', 5, 'Epargne', [['Epargne Pratique', 150, 150]], 'TOTAL D');
  const all = [...tx, ...insignis.map((t) => [t[0], 'Insignis', t[1], t[2]])];
  const spent = (l) => Math.round(all.filter((t) => t[1] === l).reduce((a, t) => a + t[3], 0) * 100) / 100;
  r = block('FGH', r + 3 + shift, 'Dépenses variables', variable.map(([l, p, forced]) => [l, p, forced ?? spent(l)]), 'TOTAL E');
  c[`F${r + 1}`] = 'Reste (E-D)'; c[`G${r + 1}`] = 10; c[`H${r + 1}`] = 200;
  c[`F${r + 4}`] = 'Epargne'; c[`G${r + 4}`] = 150; // tableau des pourcentages : ne doit pas être pris pour le bloc Epargne
  c[`F${r + 8}`] = 'Banque'; c[`G${r + 8}`] = bank;
  Object.assign(c, { J5: 'Dépenses variables', J6: 'Date', K6: 'Catégorie', L6: 'Désignation', M6: 'Coût' });
  tx.forEach((t, i) => { c[`J${7 + i}`] = /^\d{4}-/.test(t[0]) ? serial(t[0]) : t[0]; c[`K${7 + i}`] = t[1]; c[`L${7 + i}`] = t[2]; c[`M${7 + i}`] = t[3]; });
  Object.assign(c, { O27: 'Insignis ', O28: 'Date', P28: 'Désignation', Q28: 'Opération', O49: 'Total', Q49: 999 });
  insignis.forEach((t, i) => { c[`O${29 + i}`] = serial(t[0]); c[`P${29 + i}`] = t[1]; c[`Q${29 + i}`] = t[2]; });
  return c;
}

function livrets() {
  const head = (cols, r, t) => Object.fromEntries(t.map((v, i) => [cols[i] + r, v]));
  return workbook({
    Livrets: { B3: 'Epargne', C3: 'Livret', D3: 'Somme', B4: 'Pratique', C4: 'LDD Papa', D4: 280, B5: 'Sous total', D5: 280, B6: 'Léa', C6: 'Livret A ', D6: 115, B7: 'Tom', C7: 'Livret A ', D7: 50, C9: 'Total', D9: 445 },
    'Suivi Epargne Pratique': { B2: 'Epargne Pratique\nLDD Papa', ...head('BCDE', 3, ['Date', 'Mouvement', 'Objet', 'Total']), B4: serial('2026-01-01'), D4: 'Solde', E4: 100, B5: serial('2026-02-01'), C5: 200, D5: 'Epargne', E5: 300,
      B6: { error: '#VALUE!' }, C6: -20, D6: 'Eau & gaz', E6: 280, E7: 280, E8: 280, ...head('GHIJ', 9, ['Catégorie', 'Montant prévu', 'Dépensé', 'Reste']), G10: 'Eau', H10: 100, I10: 20, J10: 80, G11: 'Total', H11: 100 },
    'Suivi Livret Enfants': { B2: 'Livret A Léa', G2: 'Livret A Tom', ...head('BCDE', 3, ['Date', 'Mouvement', 'Objet', 'Total']), ...head('GHIJ', 3, ['Date', 'Mouvement', 'Objet', 'Total']),
      D4: 'Solde', E4: 100, C5: 15, D5: 'Epargne', E5: 115, I4: 'Solde', J4: 50 },
  });
}
module.exports = { workbook, month, livrets };
