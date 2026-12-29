'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-'));
const { JWT } = require('google-auth-library');
const { readWorkbook } = require('../server/xlsx-lite');
const { parseJoint, parseLivrets, fileKind, toDay } = require('../server/budget-parse');
const { cleanReport, runReport } = require('../server/budget-report');
const { router, currentKey } = require('../server/budget');
const { workbook, month, livrets } = require('./fixtures/budget-workbooks');

const joint = () => workbook({
  Neutre: month({ variable: [['Courses', 400]] }),
  Janvier: month({ variable: [['Courses', 400], ['Santé', 50], ['Insignis', 20]], tx: [['2026-01-03', 'Courses', 'Primeur', 120.5], ['2026-01-04', 'Santé', 'Pharmacie', 65]], insignis: [['2026-01-05', 'Parking', 3.2]] }),
  Février: month({ shift: 2, variable: [['Courses', 380], ['Santé', 60, 10]], tx: [['15/02/0206', 'Courses', 'PRIMEUR', 80], ['2026-02-09', 'Oubli', 'Mystère', 7]] }),
  'Suivi chèque': { B2: 'N° Chèque' },
});
const months = () => parseJoint(readWorkbook(joint()), 2026).months;

test('noms de fichiers reconnus', () => {
  assert.deepEqual(fileKind('Compte joint 2027'), { kind: 'joint', year: 2027 });
  assert.deepEqual(fileKind('Suivi Livrets 2026.xlsx'), { kind: 'livrets', year: 2026 });
  for (const n of ['Comptabilité 2027 - X', 'Copie de Compte joint 2026', 'Compte joint']) assert.equal(fileKind(n), null);
  assert.equal(toDay('31/02/2026'), null);
});

test('mois : blocs trouvés par leur titre, même décalés, et contrôles du fichier', () => {
  const [jan, fev, ...rest] = months();
  assert.equal(rest.length, 0); // ni « Neutre » ni « Suivi chèque »
  assert.deepEqual(jan.variable.lines.map((l) => [l.label, l.planned, l.actual]), [['Courses', 400, 120.5], ['Santé', 50, 65], ['Insignis', 20, 3.2]]);
  assert.equal(jan.savings.lines.length, 1);
  assert.equal(jan.fixed.lines[1].actual, null); // charge pas encore passée
  assert.deepEqual([jan.left.actual, jan.bank, jan.tx[0].day], [200, 500, '2026-01-03']);
  assert.deepEqual(jan.warnings, []);
  assert.equal(fev.fixed.planned, 180);
  assert.equal(fev.warnings.length, 3); // date illisible, total Santé différent de la liste, catégorie inconnue
});

test('livrets : soldes, mouvements et enveloppes', () => {
  const l = parseLivrets(readWorkbook(livrets()));
  assert.deepEqual(l.accounts.map((a) => [a.label, a.balance, a.moves.length]), [['Pratique', 280, 3], ['Léa', 115, 2], ['Tom', 50, 1]]);
  assert.deepEqual(l.accounts[0].envelopes, [{ label: 'Eau', planned: 100, actual: 20 }]);
  assert.equal(l.accounts[0].moves[2].label, 'Eau & gaz');
  assert.equal(l.accounts[0].moves[2].day, null);
  assert.equal(l.total, 445);
});

test('mois par défaut', () => {
  const m = [{ key: '2026-12', tx: [{ amount: 5 }] }, { key: '2027-01', tx: [] }];
  assert.equal(currentKey(m, new Date(2026, 11, 29)), '2026-12');
  assert.equal(currentKey(m, new Date(2027, 0, 1)), '2027-01');
  assert.equal(currentKey([], new Date()), null);
});

test('bilans : regroupements, comparaison et contrôles', () => {
  const run = (b) => runReport(cleanReport({ title: 'x', ...b }), months(), '2026-02');
  const byShop = run({ period: 'last3', section: 'variable', group: 'merchant', categories: ['Courses'] });
  assert.deepEqual(byShop.rows.map((r) => [r.key, r.actual, r.count]), [['primeur', 200.5, 2]]);
  assert.equal(byShop.missing, 1);
  const cmp = run({ period: 'month', categories: ['courses'], compare: true });
  assert.deepEqual([cmp.total, cmp.planned, cmp.previous.total, cmp.rows[0].previous], [80, 380, 120.5, 120.5]);
  assert.equal(run({ period: 'year', compare: true }).previous, null); // année précédente absente
  assert.deepEqual(run({ period: 'year', section: 'spending', group: 'month' }).rows.map((r) => r.key), ['2026-01', '2026-02']);
  assert.throws(() => cleanReport({ title: 'x', section: 'fixed', group: 'merchant' }));
  assert.throws(() => cleanReport({ title: 'x', period: 'custom', from: '2026-05', to: '2026-02' }));
  assert.throws(() => cleanReport({ title: ' ' }));
});

test('synchronisation Google Drive : lecture seule, passage à l\'année suivante, retrait du partage', async (t) => {
  const realFetch = global.fetch;
  const SHEET = 'application/vnd.google-apps.spreadsheet';
  const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  const calls = [];
  let drive = [
    { id: 'j26', name: 'Compte joint 2026', mimeType: SHEET, modifiedTime: '1' },
    { id: 'l26', name: 'Suivi Livrets 2026.xlsx', mimeType: XLSX, modifiedTime: '1' },
    { id: 'autre', name: 'Comptabilité 2026 - Papa', mimeType: SHEET, modifiedTime: '1' },
  ];
  t.mock.method(JWT.prototype, 'getAccessToken', async () => ({ token: 'jeton' }));
  t.mock.method(global, 'fetch', async (url, opt = {}) => {
    if (!String(url).startsWith('https://www.googleapis.com/')) return realFetch(url, opt);
    calls.push(`${opt.method || 'GET'} ${url}`);
    if (String(url).includes('files?')) return Response.json({ files: drive });
    return new Response(String(url).includes('/l26?alt=media') ? livrets() : joint());
  });
  const app = express().use(express.json({ limit: '200kb' })).use(router);
  const srv = app.listen(0);
  t.after(() => srv.close());
  const call = async (method, p, body) => {
    const r = await realFetch(`http://127.0.0.1:${srv.address().port}${p}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  assert.equal((await call('PUT', '/key', { type: 'authorized_user' })).status, 400);
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const st = await call('PUT', '/key', { type: 'service_account', client_email: 'a@b.iam.gserviceaccount.com', private_key: privateKey });
  assert.deepEqual(st.data.files.map((f) => f.kind).sort(), ['joint', 'livrets']);
  assert.ok(!JSON.stringify(st.data).includes('PRIVATE KEY'));
  assert.equal(fs.statSync(path.join(process.env.DATA_DIR, 'google-service-account.json')).mode & 0o777, 0o600);
  assert.ok(calls.every((c) => c.startsWith('GET ')) && !calls.some((c) => c.includes('/autre')));

  assert.equal((await call('POST', '/sync')).data.changed, 0); // rien de modifié : rien de retéléchargé
  drive.push({ id: 'j27', name: 'Compte joint 2027', mimeType: SHEET, modifiedTime: '2' });
  await call('POST', '/sync');
  assert.equal((await call('GET', '/')).data.month.key, '2027-02');
  assert.equal((await call('GET', '/savings')).data.savings.total, 445);
  assert.equal((await call('GET', '/reports')).data.reports.length, 4);
  drive = drive.slice(1);
  await call('POST', '/sync');
  assert.ok((await call('GET', '/')).data.months.every((k) => k.startsWith('2027')));
  assert.equal((await call('DELETE', '/key')).data.configured, false);
});
