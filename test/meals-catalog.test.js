'use strict';
// Mise à jour d'une base v3 vers le catalogue enrichi (v4) : ajouts sans doublon, étiquettes, plats masqués respectés
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-catalog-'));
const test = require('node:test'); const assert = require('node:assert');
const { db } = require('../server/db');
const V3 = require('./fixtures/meals-data-v3');

// --- base v3 : schéma sans colonne tags, catalogue d'origine, une retouche de l'utilisateur
db.exec(`CREATE TABLE foods (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, emoji TEXT NOT NULL DEFAULT '🍽️',
  cat TEXT NOT NULL DEFAULT 'epicerie', sub TEXT, months TEXT, portion REAL, unit TEXT NOT NULL DEFAULT 'g',
  shelf TEXT NOT NULL DEFAULT 'Divers', favorite INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE dishes (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, emoji TEXT NOT NULL DEFAULT '🍽️', minutes INTEGER NOT NULL DEFAULT 30,
  effort INTEGER NOT NULL DEFAULT 1, healthy INTEGER NOT NULL DEFAULT 0, flex INTEGER NOT NULL DEFAULT 0, protein_id INTEGER, starch_id INTEGER,
  veg_ids TEXT NOT NULL DEFAULT '[]', extras TEXT NOT NULL DEFAULT '[]', months TEXT, notes TEXT,
  favorite INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0);`);
const ids = new Map();
for (const [n, e, c, s, , p, u, sh] of V3.FOODS) ids.set(n, db.prepare('INSERT INTO foods (name, emoji, cat, sub, portion, unit, shelf) VALUES (?,?,?,?,?,?,?)').run(n, e, c, s || null, p, u, sh).lastInsertRowid);
for (const d of V3.DISHES) {
  db.prepare('INSERT INTO dishes (name, emoji, protein_id, starch_id, veg_ids) VALUES (?,?,?,?,?)')
    .run(d.n, d.e, ids.get(d.p) ?? null, ids.get(d.f) ?? null, JSON.stringify((d.l || []).map((x) => ids.get(x))));
}
db.prepare("UPDATE dishes SET archived = 1 WHERE name = 'Raclette'").run();
db.prepare("UPDATE dishes SET notes = 'Recette de mamie' WHERE name = 'Risotto aux champignons'").run();

const meals = require('../server/meals'); // déclenche la mise à jour du catalogue
const { FOODS, DISHES } = require('../server/meals-data');
const dish = (n) => db.prepare('SELECT * FROM dishes WHERE name = ?').all(n);

test('v3 → v4 : nouveautés ajoutées sans doublon', () => {
  assert.equal(db.prepare('SELECT COUNT(*) n FROM foods').get().n, FOODS.length);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM dishes').get().n, DISHES.length);
  assert.equal(dish('Bò bún').length, 1);
  assert.deepEqual(JSON.parse(dish('Bò bún')[0].tags), ['asiat', 'leger', 'fer']);
});

test('v3 → v4 : plats existants étiquetés, retouches conservées', () => {
  assert.ok(JSON.parse(dish('Pâtes bolognaise')[0].tags).includes('batch'));
  assert.equal(dish('Raclette').length, 1);
  assert.equal(dish('Raclette')[0].archived, 1);                       // reste masqué
  assert.equal(dish('Risotto aux champignons')[0].notes, 'Recette de mamie'); // note perso gardée
  assert.ok(dish('Blanc de dinde à la crème')[0].notes.includes('Thermomix'));
});

test('relancer ne rajoute rien, un plat supprimé ne revient pas', () => {
  assert.deepEqual(meals.seed(), { foods: 0, dishes: 0, tagged: 0 });
  db.prepare("DELETE FROM dishes WHERE name = 'Pad thaï'").run();
  meals.seed();
  assert.equal(dish('Pad thaï').length, 0);
});

test('catalogue livré cohérent', () => {
  const names = new Set(FOODS.map((f) => f[0]));
  for (const d of DISHES) {
    for (const n of [d.p, d.f, ...(d.l || []), ...(d.plus || []).map((x) => x[0])].filter(Boolean)) assert.ok(names.has(n), `${d.n} : ${n}`);
  }
});
