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

const store = (n) => db.prepare('SELECT * FROM stores WHERE name = ?').get(n);
const items = (list) => db.prepare('SELECT * FROM shopping_items WHERE list_id = ? ORDER BY id').all(list);
/** Appelle une route du module comme le ferait l'appli */
function http(method, url, body = {}) {
  let out; let status = 200;
  const res = { status(c) { status = c; return res; }, json(j) { out = j; res.headersSent = true; } };
  meals.router.handle({ method, url, originalUrl: url, body, query: {}, user: { email: 'a@x' } }, res, (e) => { throw e || new Error(`route absente : ${url}`); });
  return { status, body: out };
}

test('magasins : rayon par défaut, puis dernier choix retenu', () => {
  const [first] = db.prepare('SELECT * FROM shopping_lists').all();
  assert.equal(first.name, 'Courses');
  assert.deepEqual(items(first.id).map((x) => x.store_id), [store('Grand Frais').id, store('Carrefour').id]); // carotte, liquide vaisselle
  const tomate = http('POST', '/shopping', { name: 'Tomate' }).body.item;
  assert.equal(tomate.store_id, store('Grand Frais').id);
  http('PUT', `/shopping/${tomate.id}`, { store_id: store('Carrefour').id });
  http('DELETE', `/shopping/${tomate.id}`);
  const again = http('POST', '/shopping', { name: 'tomates', qty: 2 }).body.item;
  assert.equal(again.store_id, store('Carrefour').id);
  // même article demandé dans l'autre magasin : ligne à part
  const other = http('POST', '/shopping', { name: 'tomate', store_id: store('Grand Frais').id }).body.item;
  assert.notEqual(other.id, again.id);
  // changer les rayons d'un magasin déplace les articles, sauf ceux placés à la main ; un rayon n'a qu'un magasin
  http('PUT', `/stores/${store('Carrefour').id}`, { shelves: ['Fruits & légumes'] });
  assert.equal(store('Grand Frais').shelves, '[]');
  const by = Object.fromEntries(items(first.id).map((x) => [x.id, x]));
  assert.equal(by[other.id].store_id, store('Grand Frais').id);
  assert.equal(items(first.id)[0].store_id, store('Carrefour').id);
  assert.equal(items(first.id)[1].store_id, null); // plus de magasin pour « Divers »
  assert.equal(http('POST', '/stores', { name: 'grand frais' }).status, 400);
  assert.equal(http('GET', '/state').body.stores.length, 2);
});

test('plusieurs listes : séparées, fin de courses limitée à la liste et au magasin', () => {
  const [first] = db.prepare('SELECT * FROM shopping_lists').all();
  assert.equal(http('DELETE', `/shopping/lists/${first.id}`).status, 400); // dernière liste
  assert.equal(http('POST', '/shopping/lists', { name: ' ' }).status, 400);
  const party = http('POST', '/shopping/lists', { name: 'Anniversaire', emoji: '🎂', by_store: false }).body;
  const c = http('POST', '/shopping', { name: 'Carotte', list_id: party.id }).body.item;
  assert.equal(c.list_id, party.id); assert.equal(c.store_id, null); // pas fusionnée avec l'autre liste, pas de magasin
  // tout est coché ; on ne termine que Grand Frais (et « n'importe où ») dans la première liste
  db.prepare('UPDATE shopping_items SET checked = 1').run();
  const r = http('POST', '/shopping/done', { list_id: first.id, store_id: store('Grand Frais').id }).body;
  assert.equal(r.removed, 2);
  assert.ok(items(first.id).every((x) => x.store_id === store('Carrefour').id));
  assert.equal(items(party.id).length, 1);
  http('PUT', `/shopping/lists/${party.id}`, { name: 'Goûter', by_store: true });
  assert.equal(db.prepare('SELECT name FROM shopping_lists WHERE id = ?').get(party.id).name, 'Goûter');
  // déplacer un article, puis supprimer la liste avec le reste
  http('PUT', `/shopping/${c.id}`, { list_id: first.id });
  assert.equal(items(party.id).length, 0);
  http('POST', '/shopping', { name: 'Bougies', list_id: party.id });
  assert.equal(http('DELETE', `/shopping/lists/${party.id}`).status, 200);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM shopping_items WHERE name = 'Bougies'").get().n, 0);
  // supprimer un magasin garde ses articles
  const n = items(first.id).length;
  http('DELETE', `/stores/${store('Carrefour').id}`);
  assert.equal(items(first.id).length, n);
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
