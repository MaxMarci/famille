'use strict';
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-exp-'));
const test = require('node:test'); const assert = require('node:assert');
const { db } = require('../server/db');
const exp = require('../server/expenses');

let P;
test.before(async () => { P = await import('../public/admin/expense-parse.mjs'); });
const today = new Date(2026, 10, 24, 14, 0);

test('ticket de supermarché : total (pas le sous-total ni la TVA), date, enseigne', () => {
  const t = `CARREFOUR MARKET\n12 AV DE LA REPUBLIQUE\n63190 LEZOUX\nLAIT DEMI ECREME X6 6,54\nPATES 0,89\n\nSOUS-TOTAL 18,15\nREMISE FIDELITE -1,20\nTOTAL 16,95\ncB EMV 16,95\nNB ARTICLES 10\nTVA 5,5% HT 16,07 TVA 0,88\n24/11/2026 13:42 CAISSE 004`;
  const r = P.parseReceipt(t, today);
  assert.equal(r.amount, 16.95); assert.equal(r.date, '2026-11-24'); assert.equal(r.merchant, 'Carrefour'); assert.equal(r.category, 'courses');
});

test('facturette CB : montant sur la ligne suivante, commerçant local', () => {
  const t = `CARTE BANCAIRE\nSANS CONTACT\nA0000000421010\nLE 22/11/26 À 09:14:53\nBOULANGERIE DU CENTRE\nLEZOUX\n63190\n497OXXXXXXXX1234\nDEBIT\nMONTANT RÉEL\n4,20 EUR\nTICKET CLIENT`;
  const r = P.parseReceipt(t, today);
  assert.equal(r.amount, 4.2); assert.equal(r.date, '2026-11-22'); assert.equal(r.merchant, 'Boulangerie du Centre');
});

test('ticket carburant : « total à payer » prioritaire, prix au litre ignoré', () => {
  const t = `TOTALENERGIES\nRELAIS DE LEZOUX\nGAZOLE 38,42 L\nPRIX/L 1,749 EUR\nMONTANT 67,20 EUR\nTOTAL A PAYER 67,20 EUR\nDATE : 18.11.2026 18:05`;
  const r = P.parseReceipt(t, today);
  assert.equal(r.amount, 67.2); assert.equal(r.date, '2026-11-18'); assert.equal(r.category, 'carburant');
});

test('saisie sur une ligne', () => {
  const L = (s) => P.parseLine(s, today);
  assert.deepEqual(L('12,50 Carrefour hier'), { amount: 12.5, date: '2026-11-23', merchant: 'Carrefour', label: null, category: 'courses' });
  assert.equal(L('Pharmacie 8.90 12/11').date, '2026-11-12');
  assert.equal(L('Pharmacie 8.90 12/11').amount, 8.9);
  const k = L('Kiabi 39,99 € : pantalon Eline samedi');
  assert.equal(k.amount, 39.99); assert.equal(k.label, 'pantalon Eline'); assert.equal(k.date, '2026-11-21'); assert.equal(k.category, 'vetements');
  assert.equal(L('3.5 pain').amount, 3.5); assert.equal(L('3.5 pain').date, null);
  assert.equal(L('45€ Total - plein gazole').label, 'plein gazole');
  assert.equal(L('28/12 cadeau 30').date, '2025-12-28'); // date passée de l'an dernier
});

test('photo scannée : gardée en tmp puis rangée par mois à l\'enregistrement', () => {
  const tmp = 'tmp/0123456789abcdef01234567.jpg';
  fs.writeFileSync(path.join(exp.RECEIPTS, tmp), Buffer.from([0xff, 0xd8, 0xff]));
  const kept = exp.keepReceipt(tmp, '2026-11-22');
  assert.equal(kept, '2026/11/0123456789abcdef01234567.jpg');
  assert.ok(fs.existsSync(path.join(exp.RECEIPTS, kept)));
  assert.equal(exp.keepReceipt('../../etc/passwd', '2026-11-22'), null);
});

test('OCR réel sur les tickets d\'exemple (si tesseract est installé)', { skip: !exp.hasOcr() && 'tesseract absent' }, async () => {
  const cb = await exp.ocr(path.join(__dirname, 'fixtures/ticket-cb.jpg'));
  assert.ok(cb.ok); assert.equal(cb.guess.amount, 4.2); assert.match(cb.guess.merchant, /Boulangerie/);
  const sup = await exp.ocr(path.join(__dirname, 'fixtures/ticket-super.jpg'));
  assert.equal(sup.guess.amount, 16.95); assert.equal(sup.guess.merchant, 'Carrefour');
});

test('mémoire des commerçants dans l\'état', () => {
  db.prepare("INSERT INTO expenses(day, amount_cents, merchant, category) VALUES ('2026-11-20', 1250, 'Le Fournil', 'courses')").run();
  db.prepare("INSERT INTO expenses(day, amount_cents, merchant, category, checked_at) VALUES ('2026-11-21', 990, 'Le Fournil', 'courses', '2026-11-22')").run();
  const s = exp.stateFor();
  assert.equal(s.items.length, 2);
  assert.equal(s.merchants.find((m) => m.merchant === 'Le Fournil').n, 2);
});
