'use strict';
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-notif-'));
process.env.NOTIF_GROUP_DELAY_MS = '40';
const test = require('node:test'); const assert = require('node:assert');
const push = require('../server/push');
const sent = []; push.sendTo = async (email, p) => { sent.push({ email, ...p }); return 1; };
const { db } = require('../server/db');
require('../server/meals');
const notify = require('../server/notify');

const parents = db.prepare("SELECT id FROM members WHERE role = 'parent' ORDER BY position, id").all().map((m) => m.id);
const kids = db.prepare("SELECT id FROM members WHERE role = 'enfant' ORDER BY position, id").all().map((m) => m.id);
const [PAPA, MAMAN] = ['papa@x', 'maman@x'];
db.prepare('INSERT INTO users(email, member_id) VALUES (?,?)').run(PAPA, parents[0]);
db.prepare('INSERT INTO users(email, member_id) VALUES (?,?)').run(MAMAN, parents[1]);
for (const e of [PAPA, MAMAN]) db.prepare("INSERT INTO push_subscriptions(endpoint, email, p256dh, auth) VALUES (?, ?, 'k', 'a')").run(`https://push/${e}`, e);
const noon = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };
const at = (h, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d; };
const reset = () => { sent.length = 0; };
const setPref = (email, type, enabled, opts) => db.prepare(`INSERT INTO notif_prefs(email, type, enabled, opts) VALUES (?,?,?,?)
  ON CONFLICT(email, type) DO UPDATE SET enabled = excluded.enabled, opts = excluded.opts`).run(email, type, enabled ? 1 : 0, opts ? JSON.stringify(opts) : null);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('chaque type est envoyé par défaut, et coupé si désactivé', async () => {
  reset();
  await notify.send('routine', 'parents', { title: 'x' }, { member_ids: [], now: noon() });
  assert.deepEqual(sent.map((s) => s.email).sort(), [MAMAN, PAPA]);
  setPref(PAPA, 'routine', false);
  reset();
  await notify.send('routine', 'parents', { title: 'x' }, { now: noon() });
  assert.deepEqual(sent.map((s) => s.email), [MAMAN]);
  setPref(PAPA, 'routine', true);
});

test('personnes suivies : par défaut moi + les enfants, pas les rappels perso de l\'autre parent', async () => {
  reset();
  await notify.send('routine', 'parents', { title: 'perso maman' }, { member_ids: [parents[1]], now: noon() });
  assert.deepEqual(sent.map((s) => s.email), [MAMAN]);
  reset();
  await notify.send('routine', 'parents', { title: 'enfant' }, { member_ids: [kids[0]], now: noon() });
  assert.equal(sent.length, 2);
  // Papa ne suit plus le 1er enfant
  db.prepare('UPDATE notif_users SET members = ? WHERE email = ?').run(JSON.stringify([parents[0], kids[1]]), PAPA);
  reset();
  await notify.send('routine', 'parents', { title: 'enfant' }, { member_ids: [kids[0]], now: noon() });
  assert.deepEqual(sent.map((s) => s.email), [MAMAN]);
  db.prepare('UPDATE notif_users SET members = NULL WHERE email = ?').run(PAPA);
});

test('heures calmes : les infos attendent, les rappels programmés passent, la santé selon le réglage', async () => {
  const night = at(23, 30);
  reset();
  await notify.send('fam_shopping_done', [PAPA], { title: 'courses' }, { now: night });
  await notify.send('care_dose', [PAPA], { title: 'traitement' }, { now: night });
  await notify.send('next_dose', [PAPA], { title: 'paracétamol' }, { now: night });
  assert.deepEqual(sent.map((s) => s.title), ['traitement']);
  db.prepare('UPDATE notif_users SET quiet_allow_health = 1 WHERE email = ?').run(PAPA);
  reset();
  await notify.send('next_dose', [PAPA], { title: 'paracétamol' }, { now: night });
  assert.equal(sent.length, 1);
  const h = db.prepare("SELECT status FROM notif_history WHERE email = ? AND type = 'fam_shopping_done' ORDER BY id DESC").get(PAPA);
  assert.equal(h.status, 'quiet');
});

test('pause : plus rien jusqu\'à la reprise', async () => {
  db.prepare('UPDATE notif_users SET pause_until = ? WHERE email = ?').run(new Date(Date.now() + 3600e3).toISOString(), PAPA);
  reset();
  await notify.send('care_dose', 'parents', { title: 't' }, { now: new Date() });
  assert.deepEqual(sent.map((s) => s.email), [MAMAN]);
  db.prepare('UPDATE notif_users SET pause_until = NULL WHERE email = ?').run(PAPA);
});

test('entre parents : jamais à celui qui agit ; seuil de température', async () => {
  reset();
  await notify.events.temperature(MAMAN, { member_id: kids[0], value: 37.2, taken_at: new Date().toISOString() });
  assert.equal(sent.length, 1); assert.equal(sent[0].email, PAPA); assert.match(sent[0].body, /Mesurée par/);
  setPref(PAPA, 'fam_temp', true, { min: '38' });
  reset();
  await notify.events.temperature(MAMAN, { member_id: kids[0], value: 37.8, taken_at: new Date().toISOString() });
  assert.equal(sent.length, 0);
  await notify.events.temperature(MAMAN, { member_id: kids[0], value: 38.6, taken_at: new Date().toISOString() });
  assert.equal(sent.length, 1); assert.match(sent[0].title, /38,6/);
});

test('médicament donné : prochaine prise indiquée', async () => {
  const med = db.prepare("INSERT INTO medications(name, unit, min_interval_h) VALUES ('Doliprane', 'ml', 6)").run().lastInsertRowid;
  reset();
  const t = new Date(); t.setHours(14, 5, 0, 0);
  await notify.events.intake(PAPA, { member_id: kids[1], medication_id: med, dose: 2.4, unit: 'ml', taken_at: t.toISOString() });
  assert.equal(sent.length, 1); assert.equal(sent[0].email, MAMAN);
  assert.match(sent[0].title, /Doliprane 2,4 ml/); assert.match(sent[0].body, /dès 20:05/);
});

test('liste de courses : modifications regroupées en une notification', async () => {
  db.prepare("INSERT INTO shopping_items(name, shelf, source) VALUES ('lait', 'Crèmerie & œufs', 'manuel')").run();
  reset();
  notify.events.shopping(MAMAN, 'add', ['lait']);
  notify.events.shopping(MAMAN, 'add', ['pâtes', 'pommes']);
  notify.events.shopping(MAMAN, 'check', ['beurre']);
  await wait(120);
  assert.equal(sent.length, 1); assert.equal(sent[0].email, PAPA);
  assert.match(sent[0].title, /3 articles/); assert.match(sent[0].body, /Lait, pâtes, pommes/);
  // option « tout » : les coches sont mentionnées
  setPref(PAPA, 'fam_shopping', true, { what: 'all' });
  reset();
  notify.events.shopping(MAMAN, 'check', ['beurre']);
  await wait(120);
  assert.equal(sent.length, 1); assert.match(sent[0].title, /1 coché/);
  // option « ajouts » : une série de coches seules ne notifie pas
  setPref(PAPA, 'fam_shopping', true, { what: 'add' });
  reset();
  notify.events.shopping(MAMAN, 'check', ['beurre']);
  await wait(120);
  assert.equal(sent.length, 0);
});

test('plusieurs listes : la notification nomme la liste et l\'ouvre', async () => {
  const id = db.prepare("INSERT INTO shopping_lists(name, by_store) VALUES ('Pharmacie', 0)").run().lastInsertRowid;
  db.prepare("INSERT INTO shopping_items(name, list_id) VALUES ('pansements', ?)").run(id);
  reset();
  notify.events.shopping(MAMAN, 'add', ['pansements'], id);
  await wait(120);
  assert.match(sent[0].body, /Pansements · 1 article à acheter · Pharmacie/); assert.equal(sent[0].url, `/#/repas?t=courses&l=${id}`);
  reset();
  await notify.events.shoppingDone(MAMAN, 4, id, db.prepare("SELECT id FROM stores WHERE name = 'Grand Frais'").get().id);
  assert.match(sent[0].title, /Grand Frais/);
  db.prepare('DELETE FROM shopping_lists WHERE id = ?').run(id);
});

test('nouvelle tâche : par défaut seulement celles qui me sont attribuées', async () => {
  reset();
  await notify.events.taskNew(MAMAN, { id: 1, title: 'Appeler le garage', member_ids: JSON.stringify([parents[0]]) });
  await notify.events.taskNew(MAMAN, { id: 2, title: 'Cartable', member_ids: JSON.stringify([kids[0]]) });
  assert.deepEqual(sent.map((s) => s.body), ['Appeler le garage — ' + db.prepare('SELECT name FROM members WHERE id = ?').get(parents[0]).name]);
  setPref(PAPA, 'fam_task_new', true, { scope: 'family' });
  reset();
  await notify.events.taskNew(MAMAN, { id: 2, title: 'Cartable', member_ids: JSON.stringify([kids[0]]) });
  assert.equal(sent.length, 1);
});

test('compte sans appareil : noté dans l\'historique', async () => {
  db.prepare("INSERT INTO users(email) VALUES ('mamie@x')").run();
  await notify.send('digest', ['mamie@x'], { title: 'Programme' }, { now: noon() });
  const h = db.prepare("SELECT status FROM notif_history WHERE email = 'mamie@x'").get();
  assert.equal(h.status, 'nodevice');
});
