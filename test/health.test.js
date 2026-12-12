'use strict';
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-'));
const test = require('node:test'); const assert = require('node:assert');
const push = require('../server/push');
const sent = []; push.sendTo = async (email, p) => { sent.push(p); return 1; };
const { db, setSetting } = require('../server/db');
const health = require('../server/health');
db.prepare("INSERT INTO users(email) VALUES ('a@x')").run();
db.prepare("INSERT INTO push_subscriptions(endpoint,email,p256dh,auth) VALUES ('e','a@x','k','a')").run();
setSetting('night_start', '21:30'); setSetting('night_end', '06:30');
const H = 3600e3;
const at = (s) => new Date(s);

test('notifie quand la prochaine prise devient possible, une seule fois', async () => {
  const taken = at('2026-11-12T08:00:00+01:00');
  db.prepare('INSERT INTO intakes(member_id, medication_id, dose, taken_at) VALUES (4, 1, 500, ?)').run(taken.toISOString());
  await health.tick(new Date(taken.getTime() + 5 * H)); assert.equal(sent.length, 0);
  await health.tick(new Date(taken.getTime() + 6 * H + 60000)); assert.equal(sent.length, 1);
  assert.match(sent[0].title, /Paracétamol possible/);
  await health.tick(new Date(taken.getTime() + 6 * H + 120000)); assert.equal(sent.length, 1);
});
test('rappel de température si ≥ 38 °C, pas la nuit', async () => {
  sent.length = 0;
  const t1 = at('2026-11-12T10:00:00+01:00');
  db.prepare('INSERT INTO temperatures(member_id, value, taken_at) VALUES (3, 38.9, ?)').run(t1.toISOString());
  await health.tick(new Date(t1.getTime() + 4 * H + 30000));
  assert.equal(sent.length, 1); assert.match(sent[0].title, /Eline/);
  const t2 = at('2026-11-12T19:00:00+01:00'); // +4 h = 23:00 → nuit
  db.prepare('INSERT INTO temperatures(member_id, value, taken_at) VALUES (3, 39.2, ?)').run(t2.toISOString());
  await health.tick(new Date(t2.getTime() + 4 * H + 30000));
  assert.equal(sent.length, 1);
});
test('résumé écran', () => {
  const s = health.displaySummary(true);
  assert.ok(Array.isArray(s));
});
test('croissance : le dernier poids devient le poids du membre', () => {
  db.prepare("INSERT INTO growth(member_id, measured_on, weight_kg, height_cm) VALUES (3, '2025-01-10', 20.5, 118)").run();
  db.prepare("INSERT INTO growth(member_id, measured_on, weight_kg, height_cm) VALUES (3, '2026-01-10', 23.04, 124)").run();
  health.syncMemberWeight(3);
  assert.equal(db.prepare('SELECT weight_kg, growth_tracking FROM members WHERE id = 3').get().weight_kg, 23);
  assert.equal(db.prepare('SELECT growth_tracking FROM members WHERE id = 1').get().growth_tracking, 0);
  assert.equal(db.prepare('SELECT growth_tracking FROM members WHERE id = 3').get().growth_tracking, 1);
});
