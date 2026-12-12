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
