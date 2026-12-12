'use strict';
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-care-'));
const test = require('node:test'); const assert = require('node:assert');
const { db } = require('../server/db');
const care = require('../server/care');
const { toKey, addDays } = require('../server/recurrence');

const maman = db.prepare("SELECT id FROM members WHERE role = 'parent' ORDER BY position, id").all()[1].id;
const kid = db.prepare("SELECT id FROM members WHERE role = 'enfant' ORDER BY position, id").get().id;
const today = toKey(new Date());

function addTrt(f) {
  const r = db.prepare(`INSERT INTO treatments (member_id, name, times, days, start_date, end_date, stock, stock_alert)
    VALUES (@member_id, @name, @times, @days, @start_date, @end_date, @stock, @stock_alert)`).run({
    days: null, end_date: null, stock: null, stock_alert: 7, start_date: addDays(today, -40), ...f });
  return db.prepare('SELECT * FROM treatments WHERE id = ?').get(r.lastInsertRowid);
}

test('traitement : jours de prise, début / fin', () => {
  const t = addTrt({ member_id: kid, name: 'Antibio', times: '["08:00","20:00"]', start_date: '2026-11-10', end_date: '2026-11-16' });
  assert.deepEqual(care.timesOn(t, '2026-11-09'), []);
  assert.deepEqual(care.timesOn(t, '2026-11-10'), ['08:00', '20:00']);
  assert.deepEqual(care.timesOn(t, '2026-11-17'), []);
  const w = addTrt({ member_id: kid, name: 'Vitamine D', times: '["08:00"]', days: '[0]', start_date: '2026-11-01' });
  assert.deepEqual(care.timesOn(w, '2026-11-15'), ['08:00']); // dimanche
  assert.deepEqual(care.timesOn(w, '2026-11-16'), []);
});

test('prise cochée : stock décompté, annulation, alerte pharmacie dans le Kanban', async () => {
  const t = addTrt({ member_id: maman, name: 'Levothyrox', times: '["07:00"]', stock: 9, stock_alert: 7 });
  care.setDose({ treatment_id: t.id, date: today, time: '07:00', status: 'taken' }, 'b@x');
  assert.equal(db.prepare('SELECT stock FROM treatments WHERE id = ?').get(t.id).stock, 8);
  care.setDose({ treatment_id: t.id, date: today, time: '07:00', status: 'undo' }, 'b@x');
  assert.equal(db.prepare('SELECT stock FROM treatments WHERE id = ?').get(t.id).stock, 9);
  care.setDose({ treatment_id: t.id, date: addDays(today, -1), time: '07:00', status: 'taken' }, 'b@x');
  care.setDose({ treatment_id: t.id, date: today, time: '07:00', status: 'taken' }, 'b@x');
  await new Promise((r) => setTimeout(r, 20));
  const task = db.prepare("SELECT * FROM tasks WHERE title LIKE 'Pharmacie : Levothyrox%'").all();
  assert.equal(task.length, 1); // 7 prises = 7 jours → alerte une seule fois
  assert.equal(db.prepare('SELECT stock_warned FROM treatments WHERE id = ?').get(t.id).stock_warned, 1);
  const a = care.adherence(db.prepare('SELECT * FROM treatments WHERE id = ?').get(t.id), today);
  assert.equal(a.days.at(-1).s, 'ok');
  assert.equal(a.days.at(-2).s, 'ok');
  assert.equal(a.days.at(-3).s, 'miss');
});

test('report de 15 min puis prise', () => {
  const t = addTrt({ member_id: maman, name: 'Fer', times: '["12:00"]' });
  const d = care.setDose({ treatment_id: t.id, date: today, time: '12:00', status: 'snoozed', minutes: 15 }, 'b@x');
  assert.equal(d.status, 'snoozed');
  assert.ok(new Date(d.at) > new Date());
  assert.equal(care.setDose({ treatment_id: t.id, date: today, time: '12:00', status: 'taken' }, 'b@x').status, 'taken');
});

test('cycle : moyennes, règles en cours, prévision, retard', () => {
  db.prepare('INSERT INTO cycle_profiles (member_id) VALUES (?)').run(maman);
  const start = (k, n = 5) => { for (let i = 0; i < n; i++) care.saveDay(maman, addDays(k, i), { flow: i < 2 ? 3 : 2 }, 'b@x'); };
  const s3 = addDays(today, -2);              // règles commencées avant-hier
  const s2 = addDays(s3, -30); const s1 = addDays(s2, -28); const s0 = addDays(s1, -29);
  start(s0); start(s1); start(s2); start(s3, 3);
  const c = care.cycleInfo(maman, today);
  assert.equal(c.periods.length, 4);
  assert.equal(c.avg_cycle, 29);              // (29 + 28 + 30) / 3
  assert.equal(c.avg_period, 5);
  assert.ok(c.in_period);
  assert.equal(c.period_day, 3);
  assert.equal(c.next_start, addDays(s3, 29));
  // pas de règles notées depuis : 10 jours après, plus « en cours »
  const later = care.cycleInfo(maman, addDays(today, 10));
  assert.equal(later.in_period, false);
  assert.equal(later.day_of_cycle, 13);
  // retard
  const late = care.cycleInfo(maman, addDays(s3, 33));
  assert.equal(late.late, 4);
});

test('cycle : spotting ignoré, une journée sans saisie ne coupe pas les règles', () => {
  const m = db.prepare('INSERT INTO members (name, role) VALUES (?, ?)').run('Test', 'parent').lastInsertRowid;
  db.prepare('INSERT INTO cycle_profiles (member_id) VALUES (?)').run(m);
  care.saveDay(m, '2026-10-01', { flow: 1 }, 'x');
  care.saveDay(m, '2026-10-02', { flow: 3 }, 'x');
  care.saveDay(m, '2026-10-04', { flow: 2 }, 'x');
  const c = care.cycleInfo(m, '2026-10-20');
  assert.deepEqual(c.periods.map((p) => [p.start, p.end, p.len]), [['2026-10-02', '2026-10-04', 3]]);
  assert.equal(c.avg_cycle, 28); // valeur par défaut, pas encore d'historique
});

test('cycle privé : seul le membre concerné voit le détail', () => {
  db.prepare('UPDATE cycle_profiles SET private = 1 WHERE member_id = ?').run(maman);
  assert.equal(care.cycleFor(maman, { member_id: maman }).hidden, undefined);
  const other = care.cycleFor(maman, { member_id: 999 });
  assert.equal(other.hidden, true);
  assert.equal(other.days, undefined);
});

test('repas : jours « riches en fer » pendant les règles', () => {
  const iron = care.ironInfo(today);
  assert.ok(iron.dates.includes(today));
  assert.ok(iron.dates.includes(addDays(today, 2)));   // 5 jours en moyenne : J3 aujourd'hui → J5
  assert.ok(!iron.dates.includes(addDays(today, 10)));
  assert.equal(iron.who[0].name, null);                // profil privé : pas de prénom
});

test('bilan du jour : validation, enregistrement, symptômes rattachés au jour', () => {
  const m = db.prepare('INSERT INTO members (name, role) VALUES (?, ?)').run('Bilan', 'parent').lastInsertRowid;
  db.prepare('INSERT INTO cycle_profiles (member_id) VALUES (?)').run(m);
  assert.equal(care.cycleInfo(m, today).profile.checkin, true); // activé par défaut
  assert.throws(() => care.saveCheckin(m, today, {}, 'x'), /vide/);
  assert.throws(() => care.saveCheckin(m, today, { mood: 7 }, 'x'), /invalide/);
  care.saveCheckin(m, today, { energy: 2, mood: '4', food: 3, sport: true, symptoms: ['fatigue'], note: 'grosse journée' }, 'x');
  care.saveCheckin(m, addDays(today, -1), { stress: 5 }, 'x');
  const c = care.cycleInfo(m, today);
  assert.equal(c.checkins.length, 2);
  const k = c.checkins.find((x) => x.date === today);
  assert.deepEqual([k.energy, k.mood, k.food, k.sleep, k.sport], [2, 4, 3, null, true]);
  assert.deepEqual(c.days.find((d) => d.date === today).symptoms, ['fatigue']);
  // nouvelle saisie : remplace (pas de doublon)
  care.saveCheckin(m, today, { energy: 5 }, 'x');
  assert.equal(care.cycleInfo(m, today).checkins.filter((x) => x.date === today)[0].energy, 5);
});

test('bilan du soir : notification uniquement au téléphone de la personne, pas si déjà rempli', async () => {
  const push = require('../server/push');
  const sent = [];
  const orig = push.sendTo; push.sendTo = async (email, payload) => { sent.push({ email, payload }); return 1; };
  try {
    const m = db.prepare('INSERT INTO members (name, role) VALUES (?, ?)').run('Marion', 'parent').lastInsertRowid;
    db.prepare("INSERT INTO cycle_profiles (member_id, checkin_time) VALUES (?, '20:45')").run(m);
    db.prepare('INSERT INTO users (email, member_id) VALUES (?, ?)').run('marion@test', m);
    db.prepare('INSERT INTO users (email, member_id) VALUES (?, ?)').run('papa@test', null);
    for (const e of ['marion@test', 'papa@test']) {
      db.prepare("INSERT INTO push_subscriptions (endpoint, email, p256dh, auth) VALUES (?, ?, 'k', 'a')").run(`https://push/${e}`, e);
    }
    const at = (hh, mm, d = 0) => { const x = new Date(); x.setDate(x.getDate() + d); x.setHours(hh, mm, 30, 0); return x; };
    const day = (d) => toKey(at(12, 0, d));
    await care.tick(at(20, 40, 1));
    assert.equal(sent.filter((s) => s.payload.tag === `care-checkin-${m}`).length, 0);
    await care.tick(at(20, 46, 1));
    await care.tick(at(20, 47, 1)); // une seule fois
    const mine = sent.filter((s) => s.payload.tag === `care-checkin-${m}`);
    assert.equal(mine.length, 1);
    assert.equal(mine[0].email, 'marion@test');
    assert.equal(mine[0].payload.care.member_id, m);
    // déjà rempli le surlendemain : rien
    care.saveCheckin(m, day(2), { mood: 3 }, 'marion@test');
    await care.tick(at(20, 46, 2));
    assert.equal(sent.filter((s) => s.payload.tag === `care-checkin-${m}`).length, 1);
    // désactivé : rien
    db.prepare('UPDATE cycle_profiles SET checkin = 0 WHERE member_id = ?').run(m);
    await care.tick(at(20, 46, 3));
    assert.equal(sent.filter((s) => s.payload.tag === `care-checkin-${m}`).length, 1);
    // « Dans 1 h » : relance à l'heure du report
    db.prepare('UPDATE cycle_profiles SET checkin = 1, checkin_snooze = ? WHERE member_id = ?').run(at(21, 50, 4).toISOString(), m);
    await care.tick(at(21, 51, 4));
    assert.equal(sent.filter((s) => s.payload.tag === `care-checkin-${m}`).length, 2);
  } finally { push.sendTo = orig; }
});

test('bilan : pertes hors règles, sans effet sur le cycle', () => {
  const m = db.prepare("SELECT id FROM members WHERE role = 'enfant' ORDER BY position DESC, id DESC").get().id;
  db.prepare('INSERT OR IGNORE INTO cycle_profiles (member_id) VALUES (?)').run(m);
  care.saveCheckin(m, today, { disch: true, disch_type: 'saignement', disch_amount: 1, disch_signs: ['odeur', 'xxx'] }, 'b@x');
  let c = care.cycleInfo(m, today);
  assert.equal(c.periods.length, 0);
  assert.equal(c.checkins[0].disch, true);
  assert.deepEqual(c.checkins[0].disch_signs, ['odeur']);
  care.saveCheckin(m, today, { energy: 3 }, 'b@x'); // ancienne appli en cache : la réponse est gardée
  assert.equal(care.cycleInfo(m, today).checkins[0].disch_type, 'saignement');
  care.saveCheckin(m, today, { disch: false, disch_type: 'brunes' }, 'b@x');
  c = care.cycleInfo(m, today);
  assert.equal(c.checkins[0].disch, false);
  assert.equal(c.checkins[0].disch_type, null);
});
