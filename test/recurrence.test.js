'use strict';
process.env.TZ = 'Europe/Paris';
const test = require('node:test');
const assert = require('node:assert');
const { occursOn, nextOccurrence, describe } = require('../server/recurrence');

test('1er et 3e lundi du mois', () => {
  const r = { type: 'monthly_nth', weekday: 1, nths: [1, 3] };
  assert.ok(occursOn(r, '2026-11-02'));
  assert.ok(!occursOn(r, '2026-11-09'));
  assert.ok(occursOn(r, '2026-11-16'));
  assert.strictEqual(nextOccurrence(r, '2026-11-16'), '2026-12-07');
  assert.strictEqual(describe(r), '1er et 3e lundi du mois');
});

test('dernier vendredi', () => {
  const r = { type: 'monthly_nth', weekday: 5, nths: [-1] };
  assert.ok(occursOn(r, '2026-11-27'));
  assert.ok(!occursOn(r, '2026-11-20'));
});

test('une semaine sur deux', () => {
  const r = { type: 'weekly', days: [6], interval: 2, anchor: '2026-11-14' };
  assert.deepStrictEqual(['2026-11-14', '2026-11-21', '2026-11-28', '2026-11-07'].map((k) => occursOn(r, k)), [true, false, true, false]);
});

test('changement d\'heure sans décalage', () => {
  const r = { type: 'every_n_days', interval: 1, anchor: '2026-10-20' };
  assert.ok(occursOn(r, '2026-10-25'));
  assert.ok(occursOn(r, '2026-10-26'));
});

test('jour 31 → dernier jour des mois courts', () => {
  const r = { type: 'monthly_day', day: 31 };
  assert.ok(occursOn(r, '2027-02-28'));
  assert.ok(occursOn(r, '2026-04-30'));
});
