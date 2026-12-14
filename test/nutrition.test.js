'use strict';
const fs = require('fs'); const os = require('os'); const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fam-nut-'));
const test = require('node:test'); const assert = require('node:assert');
const express = require('express');
const { db } = require('../server/db');
const calc = require('../server/nutrition-calc');
const nut = require('../server/nutrition');

const NOW = new Date(2026, 11, 14, 16, 0);
const base = { sex: 'h', birthdate: '1986-06-01', height_cm: 178, weight_kg: 85, activity: 'leger', goal: 'maintenir', survey: {} };
const t = (over) => calc.targets(calc.cleanProfile({ ...base, ...over }, NOW), NOW);

test('objectif : Mifflin-St Jeor, déficit plafonné, plancher', () => {
  const m = t({});
  assert.equal(m.bmr, 1768);                       // 850 + 1112,5 - 200 + 5
  assert.equal(m.tdee, 2430);
  assert.equal(m.kcal, 2430);
  const lose = t({ goal: 'perdre', pace: 0.5, target_kg: 78 });
  assert.ok(lose.kcal >= m.tdee * 0.8 - 5 && lose.kcal < m.kcal);
  assert.ok(lose.weeks > 0);
  const small = t({ sex: 'f', height_cm: 155, weight_kg: 50, birthdate: '1960-01-01', activity: 'sedentaire', goal: 'perdre', pace: 0.5 });
  assert.equal(small.kcal, 1200);
});

test('pas de déficit si IMC bas, grossesse ou suivi médical', () => {
  for (const over of [{ weight_kg: 56 }, { sex: 'f', special: 'grossesse' }, { special: 'medical' }]) {
    const r = t({ goal: 'perdre', pace: 0.5, ...over });
    assert.equal(r.goal, 'maintenir'); assert.ok(r.notes.length);
  }
});

test('saisies refusées : mineur, poids visé trop bas, objectif manuel trop bas', () => {
  assert.throws(() => calc.cleanProfile({ ...base, birthdate: '2015-01-01' }, NOW), /adultes/);
  assert.throws(() => calc.cleanProfile({ ...base, target_kg: 50 }, NOW), /trop bas/);
  assert.throws(() => calc.cleanProfile({ ...base, kcal_manual: 800 }, NOW), /manuel/);
});

test('Open Food Facts : conversion, kJ, fiche incomplète', () => {
  const f = nut.fromOff({ code: '3017620422003', product_name_fr: 'Pâte à tartiner', brands: 'Marque, Autre', serving_quantity: '15', nutriments: { energy_100g: 2252, proteins_100g: 6.3, sugars_100g: 56 } });
  assert.equal(f.kcal, 538); assert.equal(f.brand, 'Marque'); assert.equal(f.portion_g, 15); assert.equal(f.fat, null);
  assert.equal(nut.fromOff({ code: '1', product_name: 'Sans énergie', nutriments: {} }), null);
});

test('recherche : accents, pluriels, ordre des mots', () => {
  assert.match(nut.searchFoods(1, 'banane')[0].name, /^Banane/);
  assert.ok(nut.searchFoods(1, 'pates cuites').some((f) => /^Pâtes .*cuites/.test(f.name)));
  assert.match(nut.searchFoods(1, 'haché steak')[0].name, /steak haché/);
  assert.equal(nut.searchFoods(1, '%_').length >= 0, true);
});

test('API : journal privé, quantités, eau, enfants exclus', async (ctx) => {
  const [papa, maman] = db.prepare("SELECT id FROM members WHERE role = 'parent' ORDER BY position").all().map((r) => r.id);
  const kid = db.prepare("SELECT id FROM members WHERE role = 'enfant'").get().id;
  let user = { email: 'papa@x', member_id: papa };
  const app = express();
  app.use(express.json(), (req, res, next) => { req.user = user; next(); }, nut.router);
  const server = app.listen(0); ctx.after(() => server.close());
  const call = async (method, url, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  assert.equal((await call('PUT', '/profile', base)).status, 200);
  const food = (await call('GET', '/foods?q=banane')).data.results[0];
  let r = await call('POST', '/entries', { meal: 'matin', food_id: food.id, grams: 200 });
  assert.equal(r.data.totals.kcal, Math.round(food.kcal * 2));
  const entry = r.data.entries[0];
  r = await call('PUT', `/entries/${entry.id}`, { grams: 100 });
  assert.equal(r.data.totals.kcal, Math.round(food.kcal));
  await call('POST', '/water', { delta: 250 });
  r = await call('POST', '/water', { delta: -500 });
  assert.equal(r.data.water, 0);

  user = { email: 'maman@x', member_id: maman };        // l'autre parent ne voit ni ne touche rien
  assert.equal((await call('GET', '/state')).data.entries.length, 0);
  assert.equal((await call('GET', '/state')).data.profile, null);
  assert.equal((await call('DELETE', `/entries/${entry.id}`)).status, 400);
  assert.equal((await call('PUT', `/entries/${entry.id}`, { grams: 5 })).status, 400);

  user = { email: 'x@x', member_id: kid };
  assert.equal((await call('GET', '/state')).status, 400);
});

test('plat composé : valeurs pour 100 g, parts, total identique aux ingrédients', () => {
  const id = (q) => nut.searchFoods(1, q)[0];
  const a = id('banane'); const b = id('riz blanc cuit');
  const d = nut.buildDish({ name: 'Essai', servings: 2, items: [{ food_id: a.id, grams: 100 }, { food_id: b.id, grams: 200 }] });
  assert.equal(d.portion_g, 150);
  assert.ok(Math.abs((d.kcal * 300) / 100 - (a.kcal + 2 * b.kcal)) < 0.5);
  assert.throws(() => nut.buildDish({ name: 'Vide', items: [] }), /ingrédients/);
  assert.throws(() => nut.buildDish({ name: 'X', items: [{ food_id: a.id }] }), /requise/);
});

test('recherche en ligne : secours si le service principal échoue, nouvelle tentative, cache', async (ctx) => {
  const real = global.fetch; ctx.after(() => { global.fetch = real; });
  const calls = [];
  const product = { code: '123456789', product_name: 'Houmous', brands: 'Démo', nutriments: { 'energy-kcal_100g': 300 } };
  let legacyTries = 0;
  global.fetch = async (url) => {
    calls.push(new URL(url).host);
    if (String(url).includes('search.openfoodfacts.org')) return new Response('', { status: 500 });
    legacyTries += 1;
    if (legacyTries === 1) return new Response('', { status: 503 });
    return new Response(JSON.stringify({ products: [product] }), { status: 200 });
  };
  assert.equal((await nut.searchOnline('houmous'))[0].name, 'Houmous');
  assert.deepEqual(calls, ['search.openfoodfacts.org', 'world.openfoodfacts.org', 'world.openfoodfacts.org']);
  await nut.searchOnline('Houmous');
  assert.equal(calls.length, 3);
  // format du service principal : « brands » en liste
  global.fetch = async () => new Response(JSON.stringify({ hits: [{ ...product, brands: ['Marque A', 'B'] }] }), { status: 200 });
  assert.equal((await nut.searchOnline('pois chiches'))[0].brand, 'Marque A');
});

test('photo : réponse Gemini bornée, rapprochement avec la base, ajout au repas', () => {
  const vision = require('../server/vision');
  const answer = { candidates: [{ content: { parts: [{ text: 'réflexion', thought: true }, { text: JSON.stringify({
    dish: 'Sandwich saumon avocat',
    items: [{ name: 'Saumon fumé', search: 'saumon fume', grams: 120, kcal: 185, protein: 22, carbs: 0, fat: 11 },
      { name: 'Chose inconnue', search: 'zzzz', grams: 9999, kcal: 5000, protein: -3, carbs: 1, fat: 1 }],
  }) }] } }] };
  const seen = vision.parseAnswer(answer);
  assert.equal(seen.items.length, 2);
  assert.deepEqual([seen.items[1].grams, seen.items[1].kcal, seen.items[1].protein], [2000, 950, 0]);
  assert.throws(() => vision.parseAnswer({}), vision.VisionError);
  const fish = nut.matchPhotoItem(1, seen.items[0]);
  assert.ok(fish.pick && /saumon/i.test(fish.options[0].name));
  const unknown = nut.matchPhotoItem(1, seen.items[1]);
  assert.equal(unknown.pick, null);
  assert.equal(unknown.options.length, 0);
  const a = nut.aiFood({ name: 'Sauce maison', ai: { kcal: 120, protein: 2, carbs: 8, fat: 9 } }, 'x@y');
  assert.equal(a.source, 'ia');
  assert.equal(nut.aiFood({ name: 'sauce maison', ai: { kcal: 125 } }, 'x@y').id, a.id);   // pas de doublon
});

test('photo : clé absente, quota, erreur passagère puis réussite', async () => {
  const vision = require('../server/vision');
  const config = require('../server/config');
  const real = global.fetch;
  try {
    config.geminiApiKey = '';
    await assert.rejects(vision.analyzePhoto('/9j/AAAA'), /GEMINI_API_KEY/);
    config.geminiApiKey = 'cle-de-test';
    global.fetch = async () => new Response('quota', { status: 429 });
    await assert.rejects(vision.analyzePhoto('/9j/AAAA'), /Quota/);
    let n = 0;
    global.fetch = async (url, opt) => {
      assert.ok(!url.includes('cle-de-test'));            // la clé voyage dans l'en-tête, pas dans l'adresse
      assert.equal(opt.headers['x-goog-api-key'], 'cle-de-test');
      return ++n === 1 ? new Response('x', { status: 503 })
        : Response.json({ candidates: [{ content: { parts: [{ text: '{"dish":"Rien","items":[]}' }] } }] });
    };
    assert.deepEqual(await vision.analyzePhoto('/9j/AAAA'), { dish: 'Rien', items: [] });
    assert.equal(n, 2);
  } finally { global.fetch = real; config.geminiApiKey = ''; }
});
