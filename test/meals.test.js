'use strict';
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-meals-'));
const test = require('node:test'); const assert = require('node:assert');
const { db, setSetting } = require('../server/db');
const meals = require('../server/meals');
const { FOODS, DISHES } = require('../server/meals-data');

const food = (n) => db.prepare('SELECT * FROM foods WHERE name = ?').get(n);
const dish = (n) => db.prepare('SELECT * FROM dishes WHERE name = ?').get(n);

test('catalogue initial : aliments et plats', () => {
  assert.equal(db.prepare('SELECT COUNT(*) n FROM foods').get().n, FOODS.length);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM dishes').get().n, DISHES.length);
  assert.deepEqual(JSON.parse(food('Poireau').months), [9, 10, 11, 12, 1, 2, 3, 4]);
  assert.equal(food('Carotte').months, null);
});

test('arrondis des quantités', () => {
  assert.equal(meals.roundQty(83, 'g'), 90);
  assert.equal(meals.roundQty(440, 'g'), 450);
  assert.equal(meals.roundQty(1020, 'g'), 1100);
  assert.equal(meals.roundQty(1, 'baguette'), 1);
  assert.equal(meals.roundQty(0.25, 'pièce'), 0.5);
  assert.equal(meals.roundQty(2.2, 'pièce'), 3);
  assert.equal(meals.roundQty(1, 'pincée'), null);
});

test('liste de courses : agrège les repas et retire le placard', () => {
  const ins = db.prepare(`INSERT INTO meal_plan (date, slot, kind, dish_id, protein_id, starch_id, veg_ids, servings) VALUES (?,?,?,?,?,?,?,?)`);
  const bolo = dish('Pâtes bolognaise');
  ins.run('2026-11-16', 'soir', 'dish', bolo.id, bolo.protein_id, bolo.starch_id, bolo.veg_ids, 4);
  ins.run('2026-11-18', 'soir', 'dish', null, food('Filet de poulet').id, food('Spaghetti').id, JSON.stringify([food('Poireau').id]), 4);
  db.prepare("INSERT INTO meal_plan (date, slot, kind, special) VALUES ('2026-11-19','soir','special','restes')").run();
  db.prepare('INSERT INTO pantry (name, food_id, qty, unit) VALUES (?,?,?,?)').run('Spaghetti', food('Spaghetti').id, 500, 'g');
  db.prepare('INSERT INTO pantry (name, food_id, qty, unit) VALUES (?,?,?,?)').run('Parmesan', food('Parmesan').id, null, 'g');

  const list = meals.computeShopping('2026-11-16', '2026-11-22');
  const by = (n) => list.find((x) => x.name === n);
  assert.equal(by('Bœuf haché').qty, 450);            // 110 g × 4 = 440 → 450
  assert.equal(by('Spaghetti').needed, 750);          // 90 × 4 × 2 repas = 720 → 750
  assert.equal(by('Spaghetti').qty, 250);             // 720 - 500 au placard = 220 → 250
  assert.ok(by('Parmesan').covered);                  // présent sans quantité = couvert
  assert.equal(by('Coulis de tomate').qty, 400);
  assert.deepEqual(by('Spaghetti').meals, ['lun soir', 'mer soir']);
  assert.equal(list[0].shelf, 'Fruits & légumes');    // trié par rayon
});

test('ajout à la liste : fusion avec un article identique', () => {
  meals.addShopping([{ name: 'carotte', qty: 300 }], 'a@x');
  meals.addShopping([{ food_id: food('Carotte').id, qty: 200, unit: 'g' }], 'a@x');
  meals.addShopping([{ name: 'Liquide vaisselle' }], 'a@x');
  const rows = db.prepare('SELECT * FROM shopping_items ORDER BY id').all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'Carotte'); assert.equal(rows[0].qty, 500); assert.equal(rows[0].shelf, 'Fruits & légumes');
  assert.equal(rows[1].shelf, 'Divers');
});

test('nom lisible et intégrations', () => {
  const p = db.prepare("SELECT * FROM meal_plan WHERE date = '2026-11-18'").get();
  assert.equal(meals.describe(p).title, 'Filet de poulet, spaghetti & poireau');
  assert.equal(meals.describe(db.prepare("SELECT * FROM meal_plan WHERE date = '2026-11-16'").get()).title, 'Pâtes bolognaise');
  assert.equal(meals.agendaItems('2026-11-16', '2026-11-22').length, 0); // planning désactivé par défaut
  setSetting('meals_in_planning', true);
  const items = meals.agendaItems('2026-11-16', '2026-11-22');
  assert.equal(items.length, 3); assert.equal(items[0].item.start, '19:00');
  const disp = meals.displayMeals(new Date('2026-11-16T10:00:00'));
  assert.equal(disp.length, 1); assert.equal(disp[0].label, 'Ce soir');
  setSetting('meals_on_display', false);
  assert.equal(meals.displayMeals(new Date('2026-11-16T10:00:00')), null);
});
