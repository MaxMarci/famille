'use strict';
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-act-'));
const test = require('node:test'); const assert = require('node:assert');
const push = require('../server/push');
const sent = []; push.sendTo = async (email, p) => { sent.push({ email, ...p }); return 1; };
const { db, setSetting } = require('../server/db');
const act = require('../server/activity');
const { toKey, addDays } = require('../server/recurrence');

setSetting('night_start', '23:30'); setSetting('night_end', '06:00');
const papa = db.prepare("SELECT id FROM members WHERE role = 'parent' ORDER BY position, id").get().id;
const kid = db.prepare("SELECT id FROM members WHERE role = 'enfant' ORDER BY position, id").get().id;
db.prepare("INSERT INTO users(email, member_id) VALUES ('papa@x', ?)").run(papa);
db.prepare("INSERT INTO push_subscriptions(endpoint, email, p256dh, auth) VALUES ('https://push/papa', 'papa@x', 'k', 'a')").run();
const today = toKey(new Date());
const stepsOf = (d) => db.prepare('SELECT * FROM activity_steps WHERE member_id = ? AND day = ?').get(papa, d);

test('profil par défaut : adultes actifs, enfants désactivés, jeton unique', () => {
  const p = act.profile(papa); const k = act.profile(kid);
  assert.equal(p.steps_on, 1); assert.equal(p.alcohol_on, 1);
  assert.equal(k.steps_on, 0); assert.equal(k.alcohol_on, 0);
  assert.ok(p.hook_token.length >= 20); assert.notEqual(p.hook_token, k.hook_token);
});

test('formats simples : nombre, {steps}, Home Assistant {state}', () => {
  assert.deepEqual(act.parsePayload('8 421').totals, [{ day: today, steps: 8421 }]);
  assert.deepEqual(act.parsePayload({ steps: 1200, date: addDays(today, -1) }).totals, [{ day: addDays(today, -1), steps: 1200 }]);
  assert.deepEqual(act.parsePayload({ state: '6543' }).totals, [{ day: today, steps: 6543 }]);
  assert.equal(act.parsePayload({ foo: 'bar' }).totals.length, 0);
});

test('Life Dashboard Companion : daily_totals prioritaires sur les enregistrements', () => {
  const p = act.parsePayload({
    source: 'health_connect',
    daily_totals: [{ date: today, steps: 9000 }, { date: addDays(today, -1), steps: 7000 }],
    steps: [{ count: 100, start_time: new Date().toISOString(), uuid: 'a' }],
  });
  assert.equal(p.totals.length, 2); assert.equal(p.records.length, 0); assert.equal(p.app, 'health_connect');
});

test('enregistrements bruts : additionnés par jour, sans doublon si renvoyés', () => {
  const t = new Date(); t.setHours(10, 0, 0, 0);
  const recs = [{ count: 500, start_time: t.toISOString(), uuid: 'r1' }, { count: 700, startTime: new Date(t.getTime() + 3600e3).toISOString(), id: 'r2' }];
  act.ingest(papa, { steps: recs });
  assert.equal(stepsOf(today).steps, 1200);
  act.ingest(papa, { steps: [recs[1], { count: 300, start_time: new Date(t.getTime() + 7200e3).toISOString(), uuid: 'r3' }] });
  assert.equal(stepsOf(today).steps, 1500);
  assert.equal(stepsOf(today).source, 'auto');
});

test('une saisie manuelle n\'est pas écrasée par l\'automatique', () => {
  const d = addDays(today, -2);
  act.ingest(papa, { steps: 4000, date: d });
  db.prepare("UPDATE activity_steps SET steps = 5555, source = 'manual' WHERE member_id = ? AND day = ?").run(papa, d);
  act.ingest(papa, { steps: 4200, date: d });
  assert.equal(stepsOf(d).steps, 5555);
});

test('notification objectif atteint, une seule fois par jour', async () => {
  sent.length = 0;
  const noon = new Date(); noon.setHours(12, 0, 0, 0);
  act.ingest(papa, { steps: 8500 });
  await act.goalCheck(papa, noon); await act.goalCheck(papa, noon);
  assert.equal(sent.length, 1); assert.match(sent[0].title, /Objectif atteint/); assert.equal(sent[0].email, 'papa@x');
});

test('rappel du soir seulement si rien n\'est noté, avec boutons', async () => {
  sent.length = 0;
  const at = new Date(); at.setHours(21, 31, 0, 0);
  await act.tick(at);
  assert.equal(sent.length, 1); assert.equal(sent[0].actions.length, 2);
  await act.tick(at); assert.equal(sent.length, 1);
});

test('bilan de la semaine', () => {
  const monday = require('../server/recurrence').mondayOf(today);
  db.prepare('INSERT OR REPLACE INTO activity_alcohol(member_id, day, units) VALUES (?,?,?)').run(papa, monday, 2);
  db.prepare('INSERT OR REPLACE INTO activity_sport(member_id, day) VALUES (?,?)').run(papa, monday);
  const w = act.weekStats(papa, monday);
  assert.equal(w.sport, 1); assert.equal(w.units, 2); assert.equal(w.dry, 6);
});

test('suivi alcool privé : masqué pour l\'autre parent', () => {
  db.prepare('UPDATE activity_profiles SET alcohol_private = 1 WHERE member_id = ?').run(papa);
  const other = act.stateFor({ email: 'maman@x', member_id: 9999 });
  assert.equal(other.alcohol.filter((a) => a.member_id === papa).length, 0);
  assert.ok(other.profiles.find((p) => p.member_id === papa).alcohol_hidden);
  const self = act.stateFor({ email: 'papa@x', member_id: papa });
  assert.ok(self.alcohol.some((a) => a.member_id === papa));
});

// ---------------------------------------------------------------- temps dehors (par l'API)
const express = require('express');
const app = express().use(express.json(), (req, res, next) => { req.user = { email: 'papa@x', member_id: papa }; next(); }, act.router);
let base; let server;
test.before(() => new Promise((r) => { server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; r(); }); }));
test.after(() => server.close());
const call = async (method, url, body) => {
  const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
};
const outside = (data, id, d) => data.outdoor.filter((x) => x.member_id === id && x.day === d).map((x) => x.minutes);

test('dehors : une sortie pour plusieurs membres, durées additionnées, « pas sorti » remplacé', async () => {
  const d = addDays(today, -3);
  await call('POST', '/outdoor', { member_ids: [papa], day: d, minutes: 0 });
  await call('POST', '/outdoor', { member_ids: [papa, kid], day: d, minutes: 45, kind: 'parc' });
  let { data } = await call('POST', '/outdoor', { member_ids: [kid], day: d, minutes: 30 });
  assert.deepEqual(outside(data, papa, d), [45]);
  assert.deepEqual(outside(data, kid, d), [45, 30]);
  const row = data.outdoor.find((x) => x.member_id === papa && x.day === d);
  ({ data } = await call('DELETE', `/outdoor/${row.id}?all=1`));
  assert.deepEqual(outside(data, papa, d), []); assert.deepEqual(outside(data, kid, d), [30]);
});

test('dehors : saisies invalides refusées, sans enregistrement partiel', async () => {
  const d = addDays(today, -4);
  assert.equal((await call('POST', '/outdoor', { member_ids: [], day: d, minutes: 30 })).status, 400);
  assert.equal((await call('POST', '/outdoor', { member_ids: [papa], day: d })).status, 400);
  await call('POST', '/outdoor', { member_ids: [kid], day: d, minutes: 1400 });
  assert.equal((await call('POST', '/outdoor', { member_ids: [papa, kid], day: d, minutes: 60 })).status, 400);
  assert.deepEqual(outside(act.stateFor({ member_id: papa }), papa, d), []);
});

test('dehors : le sondage n\'écrase pas une réponse déjà donnée', async () => {
  const d = addDays(today, -5);
  await call('POST', '/outdoor', { member_ids: [kid], day: d, minutes: 45 });
  const { data } = await call('PUT', '/outdoor/poll', { day: d, answers: [{ member_id: papa, minutes: 0 }, { member_id: kid, minutes: 120 }] });
  assert.deepEqual(outside(data, papa, d), [0]); assert.deepEqual(outside(data, kid, d), [45]);
  assert.equal(data.skipped.length, 1);
});

test('dehors : sondage quotidien une fois, seulement s\'il manque une réponse, bouton « 1 h pour tous »', async () => {
  sent.length = 0;
  const at = (offset) => { const x = new Date(); x.setDate(x.getDate() + offset); x.setHours(18, 1, 0, 0); return x; };
  await call('PUT', `/profiles/${papa}`, { outdoor_poll_time: '18:00' });
  await call('POST', '/outdoor', { member_ids: [kid], day: today, minutes: 20 });
  await act.tick(at(0)); await act.tick(at(0));
  const polls = () => sent.filter((s) => s.tag === 'activity-outdoor');
  assert.equal(polls().length, 1); assert.equal(polls()[0].actions.length, 2);
  await call('POST', '/quick', { action: 'out-60', ...polls()[0].activity });
  const s = act.stateFor({ member_id: papa });
  assert.deepEqual(outside(s, papa, today), [60]); assert.deepEqual(outside(s, kid, today), [20]);
  await call('PUT', '/outdoor/poll', { day: addDays(today, -1), answers: s.profiles.map((p) => ({ member_id: p.member_id, minutes: 30 })) });
  await act.tick(at(-1)); assert.equal(polls().length, 1);
  await call('PUT', `/profiles/${papa}`, { outdoor_poll_time: '' });
  assert.equal(act.stateFor({ member_id: papa }).outdoor_poll_time, null);
});
