'use strict';
/*
 * Lecture minimale d'un classeur .xlsx (valeurs calculées uniquement, jamais d'écriture).
 * readWorkbook(buffer) → [{ name, lastRow, cell('B7') }] ; une cellule vaut nombre, texte, booléen ou null.
 */
const { unzipSync, strFromU8 } = require('fflate');

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e] ?? m;
  const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
});
const attr = (s, name) => { const m = s.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)); return m ? decode(m[1]) : null; };
/** Texte d'un bloc <si> ou <is> : concatène les <t>, sans les annotations phonétiques. */
const text = (xml) => decode([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));

function readSheet(name, xml, shared) {
  const cells = new Map();
  let lastRow = 0;
  for (const m of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
    if (!m[2]) continue;
    const ref = attr(m[1], 'r');
    const type = attr(m[1], 't');
    const raw = m[2].match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/)?.[1];
    let v = null;
    if (type === 'inlineStr') v = text(m[2]);
    else if (raw == null || type === 'e') v = null; // formule en erreur (#VALUE!…) : traitée comme vide
    else if (type === 's') v = shared[Number(raw)] ?? null;
    else if (type === 'b') v = raw === '1';
    else if (type === 'str' || type === 'd') v = decode(raw);
    else { v = Number(raw); if (!Number.isFinite(v)) v = null; }
    if (v == null || v === '' || !ref) continue;
    cells.set(ref, v);
    lastRow = Math.max(lastRow, Number(ref.replace(/\D/g, '')));
  }
  return { name, lastRow, cell: (ref) => cells.get(ref) ?? null };
}

function readWorkbook(buf) {
  const zip = unzipSync(new Uint8Array(buf), { filter: (f) => /^xl\/(workbook\.xml|sharedStrings\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(f.name) });
  const file = (p) => (zip[p] ? strFromU8(zip[p]) : '');
  const book = file('xl/workbook.xml');
  if (!book) throw new Error('Ce fichier n\'est pas un classeur Excel lisible');
  const shared = [...file('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => text(m[1]));
  const rels = new Map([...file('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b([^>]*)>/g)].map((m) => [attr(m[1], 'Id'), attr(m[1], 'Target')]));
  return [...book.matchAll(/<sheet\b([^>]*)>/g)].map((m) => {
    const target = String(rels.get(attr(m[1], 'r:id')) || '').replace(/^\/?(xl\/)?/, 'xl/');
    return readSheet(attr(m[1], 'name'), file(target), shared);
  });
}

module.exports = { readWorkbook };
