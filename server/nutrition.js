'use strict';
/*
 * Module Nutrition — journal alimentaire, eau, objectif calories et macros, base d'aliments, codes-barres.
 *
 *  - API sous /api/nutrition (session parent).
 *  - Journal, profil et pesées strictement personnels : chacun ne lit et n'écrit QUE les siens
 *    (le membre vient de la session, jamais de la requête). La base d'aliments est commune.
 *  - Base : table Ciqual 2025 de l'Anses (Licence Ouverte) + vos aliments + produits scannés.
 *  - Photo d'un plat : aliments reconnus par Gemini (vision.js), rapprochés de la base.
 *  - Codes-barres et recherche de marques : Open Food Facts (licence ODbL), appelé par le serveur.
 */
const express = require('express');
const { db } = require('./db');
const config = require('./config');
const calc = require('./nutrition-calc');
const vision = require('./vision');
const { toKey, addDays } = require('./recurrence');

db.exec(`
CREATE TABLE IF NOT EXISTS nutri_foods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,                  -- ciqual | off | perso
  code TEXT,                             -- code Ciqual ou code-barres
  name TEXT NOT NULL,
  brand TEXT,
  search TEXT NOT NULL,                  -- nom + marque sans accents
  emoji TEXT NOT NULL DEFAULT '🍽️',
  kcal REAL NOT NULL,                    -- pour 100 g ou 100 ml
  protein REAL, carbs REAL, fat REAL, fiber REAL, sugars REAL, satfat REAL, salt REAL,
  portion_g REAL,
  portion_label TEXT,
  nutriscore TEXT,
  created_by TEXT,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_nutri_foods_code ON nutri_foods(source, code);
CREATE TABLE IF NOT EXISTS nutri_profiles (
  member_id INTEGER PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS nutri_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  meal TEXT NOT NULL,                    -- matin | midi | soir | collation
  food_id INTEGER REFERENCES nutri_foods(id) ON DELETE SET NULL,
  name TEXT NOT NULL,                    -- valeurs figées : modifier un aliment ne réécrit pas l'historique
  emoji TEXT,
  grams REAL,
  kcal REAL NOT NULL,
  protein REAL, carbs REAL, fat REAL, fiber REAL, sugars REAL, satfat REAL, salt REAL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_nutri_entries ON nutri_entries(member_id, day);
CREATE TABLE IF NOT EXISTS nutri_water (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  ml INTEGER NOT NULL,
  PRIMARY KEY (member_id, day)
);
CREATE TABLE IF NOT EXISTS nutri_weights (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  kg REAL NOT NULL,
  PRIMARY KEY (member_id, day)
);
CREATE TABLE IF NOT EXISTS nutri_favorites (
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  food_id INTEGER NOT NULL REFERENCES nutri_foods(id) ON DELETE CASCADE,
  PRIMARY KEY (member_id, food_id)
);
`);

// v10.1 : plats composés (liste des ingrédients)
if (!db.prepare('PRAGMA table_info(nutri_foods)').all().some((c) => c.name === 'recipe')) {
  db.exec('ALTER TABLE nutri_foods ADD COLUMN recipe TEXT');
}

const MEALS = ['matin', 'midi', 'soir', 'collation'];
const NUTRIENTS = ['protein', 'carbs', 'fat', 'fiber', 'sugars', 'satfat', 'salt'];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const norm = (s) => String(s || '').toLowerCase().replace(/œ/g, 'oe').replace(/æ/g, 'ae')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9%]+/g, ' ').trim();

// ---------------------------------------------------------------- base d'aliments
const GROUP_EMOJI = { '01': '🍲', '02': '🥬', '03': '🌾', '04': '🍗', '05': '🧀', '06': '🥤', '07': '🍬', '08': '🍨', '09': '🧈', 10: '🧂', 11: '🍼' };
const NAME_EMOJI = [
  [/^banane/, '🍌'], [/^pomme de terre/, '🥔'], [/^pomme/, '🍎'], [/^oeuf/, '🥚'], [/^pain/, '🥖'], [/^riz/, '🍚'], [/^pates/, '🍝'],
  [/^pizza/, '🍕'], [/^yaourt|^fromage blanc/, '🥛'], [/^lait/, '🥛'], [/^cafe/, '☕'], [/^eau/, '💧'], [/^biere/, '🍺'], [/^vin /, '🍷'],
  [/^saumon|^thon|^cabillaud|^poisson/, '🐟'], [/^boeuf|^steak|^porc|^veau|^agneau/, '🥩'], [/^jambon/, '🥓'], [/^carotte/, '🥕'],
  [/^tomate/, '🍅'], [/^salade|^laitue/, '🥗'], [/^orange|^clementine|^mandarine/, '🍊'], [/^fraise/, '🍓'], [/^avocat/, '🥑'],
  [/^huile/, '🫒'], [/^chocolat/, '🍫'], [/^biscuit|^cookie/, '🍪'], [/^croissant|^brioche/, '🥐'], [/^soupe|^potage/, '🥣'],
  [/^sandwich/, '🥪'], [/^frites/, '🍟'],
];
// portions usuelles proposées à la saisie (grammes)
const PORTIONS = [
  [/^oeuf (cru|dur|a la coque|poche|au plat)/, 55, '1 œuf'], [/^oeuf, blanc/, 35, '1 blanc'],
  [/^banane/, 120, '1 banane'], [/^pomme, /, 150, '1 pomme'], [/^orange, /, 150, '1 orange'], [/^clementine|^mandarine/, 70, '1 fruit'],
  [/^kiwi/, 75, '1 kiwi'], [/^pain/, 40, '2 tranches'], [/^croissant/, 60, '1 croissant'], [/^yaourt|^lait fermente/, 125, '1 pot'],
  [/^fromage blanc/, 100, '1 pot'], [/^lait /, 200, '1 verre'], [/^huile/, 10, '1 c. à soupe'], [/^beurre /, 10, '1 noisette'],
  [/^sucre /, 5, '1 morceau'], [/^confiture|^miel/, 20, '1 c. à soupe'], [/^riz .*cuit/, 180, '1 assiette'], [/^pates .*cuites/, 200, '1 assiette'],
  [/^riz .*cru|^pates .*crues/, 70, '1 portion crue'], [/^cafe.*pret/, 100, '1 tasse'], [/^biere/, 250, '1 demi'], [/^vin /, 120, '1 verre'],
  [/^jus|^soda|^cola|^boisson/, 200, '1 verre'], [/^jambon/, 45, '1 tranche'], [/^pizza/, 200, '1/2 pizza'], [/^soupe|^potage/, 300, '1 bol'],
  [/^fromage|^comte|^emmental|^cantal|^camembert|^saint nectaire|^reblochon/, 30, '1 part'], [/^burrata|^mozzarella/, 60, '1/2 boule'],
  [/^steak|^boeuf, steak/, 100, '1 steak'], [/^poulet|^dinde|^saumon|^cabillaud/, 120, '1 portion'], [/^avocat/, 80, '1/2 avocat'],
];
const emojiFor = (search, grp) => (/^sandw/.test(search) && '🥪') || (NAME_EMOJI.find(([re]) => re.test(search)) || [])[1] || GROUP_EMOJI[grp] || '🍽️';
function portionFor(name) {
  const n = name.toLowerCase().replace(/œ/g, 'oe').normalize('NFD').replace(/[̀-ͯ]/g, '');
  const p = PORTIONS.find(([re]) => re.test(n));
  return p ? [p[1], p[2]] : [null, null];
}

function importCiqual() {
  if (db.prepare("SELECT 1 FROM nutri_foods WHERE source = 'ciqual' LIMIT 1").get()) return 0;
  const rows = require('./ciqual.json');
  const ins = db.prepare(`INSERT OR IGNORE INTO nutri_foods(source, code, name, search, emoji, kcal, protein, carbs, fat, fiber, sugars, satfat, salt, portion_g, portion_label)
                          VALUES ('ciqual',?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  db.transaction(() => {
    for (const [code, name, grp, kcal, protein, carbs, fat, fiber, sugars, satfat, salt] of rows) {
      const search = norm(name);
      ins.run(String(code), name, search, emojiFor(search, grp), kcal, protein, carbs, fat, fiber, sugars, satfat, salt, ...portionFor(name));
    }
  })();
  console.log(`[nutrition] table Ciqual importée : ${rows.length} aliments`);
  return rows.length;
}
importCiqual();

// ---------------------------------------------------------------- outils
class BadRequest extends Error {}
const bad = (m) => { throw new BadRequest(m); };
const wrap = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (!res.headersSent) res.json(out);
  } catch (e) {
    if (e instanceof BadRequest || e instanceof calc.ProfileError || e instanceof vision.VisionError) return res.status(400).json({ error: e.message });
    console.error('[nutrition]', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
};
/** Le membre est toujours celui du compte connecté, et un adulte. */
function me(req) {
  const m = req.user && req.user.member_id && db.prepare('SELECT * FROM members WHERE id = ?').get(req.user.member_id);
  if (!m) bad('Votre compte n\'est associé à aucune personne (Réglages → comptes)');
  if (m.role !== 'parent') bad('Suivi réservé aux adultes');
  return m;
}
function day(v) {
  const d = v || toKey(new Date());
  if (!DAY_RE.test(d)) bad('Date invalide');
  if (d > addDays(toKey(new Date()), 1)) bad('La date est dans le futur');
  return d;
}
const meal = (v) => (MEALS.includes(v) ? v : bad('Repas inconnu'));
const n1 = (v) => (v == null ? null : Math.round(v * 10) / 10);
function optNum(v, max, label) {
  if (v == null || v === '') return null;
  const x = Number(String(v).replace(',', '.'));
  if (!(x >= 0 && x <= max)) bad(`${label} : valeur à vérifier`);
  return x;
}

const profileOf = (id) => {
  const r = db.prepare('SELECT data FROM nutri_profiles WHERE member_id = ?').get(id);
  return r ? JSON.parse(r.data) : null;
};
const saveProfile = (id, p) => db.prepare(`INSERT INTO nutri_profiles(member_id, data) VALUES (?,?)
  ON CONFLICT(member_id) DO UPDATE SET data = excluded.data, updated_at = datetime('now')`).run(id, JSON.stringify(p));

function totals(entries) {
  const t = { kcal: 0 };
  NUTRIENTS.forEach((k) => { t[k] = 0; });
  for (const e of entries) {
    t.kcal += e.kcal;
    NUTRIENTS.forEach((k) => { t[k] += e[k] || 0; });
  }
  t.kcal = Math.round(t.kcal);
  NUTRIENTS.forEach((k) => { t[k] = n1(t[k]); });
  return t;
}

/** Une ligne par jour noté, sur la période [from, to]. */
function dailyRows(memberId, from, to) {
  return db.prepare(`SELECT day, SUM(kcal) AS kcal, SUM(protein) AS protein, SUM(carbs) AS carbs, SUM(fat) AS fat, SUM(fiber) AS fiber,
      COUNT(DISTINCT meal) AS meals FROM nutri_entries WHERE member_id = ? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day`)
    .all(memberId, from, to);
}
/** Moyennes sur les 7 jours précédents : seuls les jours avec au moins 2 repas notés comptent. */
function weekAverage(memberId, d) {
  const rows = dailyRows(memberId, addDays(d, -7), addDays(d, -1)).filter((r) => r.meals >= 2);
  if (!rows.length) return { days: 0 };
  const avg = (k) => rows.reduce((s, r) => s + (r[k] || 0), 0) / rows.length;
  return { days: rows.length, kcal: avg('kcal'), protein: avg('protein'), fiber: avg('fiber') };
}
const tableExists = (name) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
function activityOf(memberId, d) {
  if (!tableExists('activity_sport')) return { sport: null, steps: null, alcoholDay: 0, alcoholWeek: 0 };
  return {
    sport: db.prepare('SELECT kind, minutes FROM activity_sport WHERE member_id = ? AND day = ?').get(memberId, d) || null,
    steps: db.prepare('SELECT steps FROM activity_steps WHERE member_id = ? AND day = ?').get(memberId, d)?.steps ?? null,
    alcoholDay: db.prepare('SELECT units FROM activity_alcohol WHERE member_id = ? AND day = ?').get(memberId, d)?.units || 0,
    alcoholWeek: db.prepare('SELECT SUM(units) AS u FROM activity_alcohol WHERE member_id = ? AND day BETWEEN ? AND ?').get(memberId, addDays(d, -6), d).u || 0,
  };
}

function prefill(m) {
  const g = tableExists('growth') ? db.prepare(`SELECT
      (SELECT weight_kg FROM growth WHERE member_id = ? AND weight_kg IS NOT NULL ORDER BY measured_on DESC LIMIT 1) AS weight_kg,
      (SELECT height_cm FROM growth WHERE member_id = ? AND height_cm IS NOT NULL ORDER BY measured_on DESC LIMIT 1) AS height_cm`).get(m.id, m.id) : {};
  return { birthdate: m.birthdate || null, weight_kg: g.weight_kg || m.weight_kg || null, height_cm: g.height_cm || null };
}

function stateFor(m, d, now = new Date()) {
  const profile = profileOf(m.id);
  const entries = db.prepare('SELECT * FROM nutri_entries WHERE member_id = ? AND day = ? ORDER BY id').all(m.id, d);
  const water = db.prepare('SELECT ml FROM nutri_water WHERE member_id = ? AND day = ?').get(m.id, d)?.ml || 0;
  const sums = totals(entries);
  const act = activityOf(m.id, d);
  const out = {
    day: d, today: toKey(now), me: { id: m.id, name: m.name, avatar: m.avatar }, profile,
    prefill: profile ? null : prefill(m),
    activities: Object.entries(calc.ACTIVITY).map(([id, a]) => ({ id, label: a.label })),
    entries, totals: sums, water, targets: null, advice: [],
    activity: { sport: !!act.sport, sport_kcal: 0, steps: act.steps, alcohol: act.alcoholDay },
  };
  if (!profile) return out;
  const t = calc.targets(profile, now);
  const burned = calc.sportKcal(act.sport, profile.weight_kg);
  out.activity.sport_kcal = burned;
  t.bonus = profile.add_sport ? burned : 0;
  if (act.sport && !profile.water_manual) t.water += 500;
  out.targets = t;
  out.advice = calc.advice({
    profile, targets: { ...t, kcal: t.kcal + t.bonus }, totals: sums, water, count: entries.length,
    isToday: d === out.today, hour: now.getHours(), week: weekAverage(m.id, d), alcoholWeek: act.alcoholWeek,
    dayIndex: Math.floor(Date.parse(d) / 86400000),
  });
  return out;
}

// ---------------------------------------------------------------- recherche
const FOOD_COLS = 'f.*, (SELECT 1 FROM nutri_favorites v WHERE v.food_id = f.id AND v.member_id = @me) AS favorite';

function searchFoods(memberId, q) {
  const words = norm(q).split(' ').filter(Boolean).slice(0, 6);
  if (!words.length) return [];
  const params = { me: memberId, start: `${words.join(' ')}%`, head: `${q.trim().split(',')[0]},%` };
  // mot entier (« pâtes » avant « pâte sablée »)
  const exact = words.map((w, i) => { params[`x${i}`] = `% ${w} %`; return `(' ' || f.search || ' ' LIKE @x${i})`; }).join(' + ');
  const where = words.map((w, i) => {
    // « pâtes » trouve « pate » et inversement
    params[`w${i}`] = `%${w.length > 3 ? w.replace(/s$/, '') : w}%`;
    return `f.search LIKE @w${i}`;
  }).join(' AND ');
  return db.prepare(`SELECT ${FOOD_COLS},
      (SELECT COUNT(*) FROM nutri_entries e WHERE e.food_id = f.id AND e.member_id = @me) AS uses
    FROM nutri_foods f WHERE f.archived = 0 AND ${where}
    ORDER BY uses DESC, favorite IS NULL, (${exact}) DESC,
      (f.search LIKE '% poudre%' OR f.search LIKE '% seche%' OR f.search LIKE '%farcies%'), (f.name LIKE @head) DESC, (f.search LIKE @start) DESC,
      (f.search LIKE 'sandwich%'), f.source = 'ciqual', (f.search LIKE '%aliment moyen%') DESC, LENGTH(f.name) LIMIT 40`).all(params);
}

function suggestions(memberId, m) {
  const recent = db.prepare(`SELECT ${FOOD_COLS}, COUNT(e.id) AS uses, MAX(e.day) AS last_day,
      (SELECT grams FROM nutri_entries x WHERE x.food_id = f.id AND x.member_id = @me ORDER BY x.id DESC LIMIT 1) AS last_grams
    FROM nutri_entries e JOIN nutri_foods f ON f.id = e.food_id
    WHERE e.member_id = @me AND f.archived = 0 AND e.day >= @since
    GROUP BY f.id ORDER BY SUM(e.meal = @meal) DESC, uses DESC, last_day DESC LIMIT 20`)
    .all({ me: memberId, meal: m || '', since: addDays(toKey(new Date()), -60) });
  const favorites = db.prepare(`SELECT ${FOOD_COLS} FROM nutri_foods f JOIN nutri_favorites v2 ON v2.food_id = f.id AND v2.member_id = @me
    WHERE f.archived = 0 ORDER BY f.name`).all({ me: memberId });
  const mine = db.prepare(`SELECT ${FOOD_COLS} FROM nutri_foods f WHERE f.source != 'ciqual' AND f.archived = 0 ORDER BY f.id DESC LIMIT 60`).all({ me: memberId });
  // tout ce qui a déjà été mangé, le plus fréquent d'abord : filtré dans le téléphone dès la 1re lettre
  const habits = db.prepare(`SELECT ${FOOD_COLS}, COUNT(e.id) AS uses,
      (SELECT grams FROM nutri_entries x WHERE x.food_id = f.id AND x.member_id = @me ORDER BY x.id DESC LIMIT 1) AS last_grams
    FROM nutri_entries e JOIN nutri_foods f ON f.id = e.food_id
    WHERE e.member_id = @me AND f.archived = 0
    GROUP BY f.id ORDER BY uses DESC, SUM(e.meal = @meal) DESC, MAX(e.day) DESC LIMIT 300`).all({ me: memberId, meal: m || '' });
  return { recent, favorites, mine, habits };
}

// ---------------------------------------------------------------- Open Food Facts
const OFF = 'https://world.openfoodfacts.org';
const OFF_FIELDS = 'code,product_name,product_name_fr,brands,nutriments,serving_quantity,serving_size,nutriscore_grade';

/** Produit Open Food Facts → aliment (null si le nom ou l'énergie manquent). */
function fromOff(p) {
  if (!p) return null;
  const n = p.nutriments || {};
  const val = (k, max = 100) => {
    const x = Number(n[`${k}_100g`]);
    return n[`${k}_100g`] != null && n[`${k}_100g`] !== '' && x >= 0 && x <= max ? x : null;
  };
  let kcal = val('energy-kcal', 950);
  if (kcal == null) { const kj = val('energy', 4000); if (kj != null) kcal = kj / 4.184; }
  const name = String(p.product_name_fr || p.product_name || '').trim().slice(0, 120);
  const code = String(p.code || '').replace(/\D/g, '');
  if (!name || kcal == null || !code) return null;
  // « brands » : texte sur la fiche produit, liste dans le service de recherche
  const brand = String([].concat(p.brands || '')[0] || '').split(',')[0].trim().slice(0, 60) || null;
  const serving = Number(p.serving_quantity);
  return {
    source: 'off', code, name, brand, emoji: '🛒', kcal: Math.round(kcal),
    protein: val('proteins'), carbs: val('carbohydrates'), fat: val('fat'), fiber: val('fiber'),
    sugars: val('sugars'), satfat: val('saturated-fat'), salt: val('salt'),
    portion_g: serving > 0 && serving <= 2000 ? serving : null,
    portion_label: serving > 0 && serving <= 2000 ? '1 portion' : null,
    nutriscore: /^[a-e]$/.test(p.nutriscore_grade || '') ? p.nutriscore_grade : null,
  };
}

const pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
class OffError extends BadRequest {}

/** Une seconde tentative automatique si le serveur est lent ou momentanément indisponible. */
async function offFetch(url, { timeout = 9000, tries = 2 } = {}) {
  let why = '';
  for (let i = 0; i < tries; i++) {
    if (i) await pause(700);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': `FamilleApp/10 (${config.publicUrl}; ${config.vapidSubject.replace('mailto:', '')})` },
        signal: AbortSignal.timeout(timeout),
      });
      if (res.status === 404) return null;
      if (res.status === 429) throw new OffError('Trop de recherches d\'affilée : réessayez dans une minute');
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data) return data;
        why = 'réponse illisible';
      } else why = `HTTP ${res.status}`;
    } catch (e) {
      if (e instanceof OffError) throw e;
      why = e.name === 'TimeoutError' ? `pas de réponse en ${timeout / 1000} s` : (e.cause?.code || e.message);
    }
    console.warn(`[nutrition] ${new URL(url).host} : ${why} (essai ${i + 1}/${tries})`);
  }
  throw new OffError('Open Food Facts ne répond pas pour le moment');
}

// Recherche par texte : service « Search-a-licious », ancienne recherche en secours (10 / minute au maximum).
const searchCache = new Map();
const calls = { main: [], legacy: [], photo: [] };
function allow(kind, max) {
  const now = Date.now();
  calls[kind] = calls[kind].filter((t) => now - t < 60000);
  if (calls[kind].length >= max) return false;
  calls[kind].push(now);
  return true;
}

async function searchOnline(q) {
  const key = norm(q);
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 3600000) return hit.results;
  const parse = (list) => (list || []).map(fromOff).filter(Boolean);
  let results = null;
  let error = null;
  if (allow('main', 30)) {
    try {
      const data = await offFetch(`https://search.openfoodfacts.org/search?q=${encodeURIComponent(key)}&langs=fr&page_size=20&fields=${OFF_FIELDS}`, { timeout: 6000, tries: 1 });
      if (data && Array.isArray(data.hits)) results = parse(data.hits);
    } catch (e) { error = e; }
  }
  if (!results?.length && allow('legacy', 8)) {
    try {
      const data = await offFetch(`${OFF}/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=20&sort_by=unique_scans_n&fields=${OFF_FIELDS}`);
      results = parse(data && data.products);
    } catch (e) { error = e; }
  }
  if (!results) throw error || new OffError('Trop de recherches d\'affilée : réessayez dans une minute');
  if (results.length) {
    searchCache.set(key, { at: Date.now(), results });
    if (searchCache.size > 300) searchCache.delete(searchCache.keys().next().value);
  }
  return results;
}

const FOOD_FIELDS = ['source', 'code', 'name', 'brand', 'search', 'emoji', 'kcal', ...NUTRIENTS, 'portion_g', 'portion_label', 'nutriscore', 'created_by', 'recipe'];
function insertFood(f) {
  const row = { brand: null, code: null, portion_g: null, portion_label: null, nutriscore: null, created_by: null, ...f };
  row.search = norm(`${row.name} ${row.brand || ''}`);
  const info = db.prepare(`INSERT INTO nutri_foods(${FOOD_FIELDS.join(',')}) VALUES (${FOOD_FIELDS.map((k) => `@${k}`).join(',')})
    ON CONFLICT(source, code) DO UPDATE SET archived = 0`).run(Object.fromEntries(FOOD_FIELDS.map((k) => [k, row[k] ?? null])));
  return row.code
    ? db.prepare('SELECT * FROM nutri_foods WHERE source = ? AND code = ?').get(row.source, row.code)
    : db.prepare('SELECT * FROM nutri_foods WHERE id = ?').get(info.lastInsertRowid);
}

const validBarcode = (c) => /^\d{8,14}$/.test(c);

async function byBarcode(code) {
  if (!validBarcode(code)) bad('Code-barres invalide');
  // une fiche saisie à la main sur ce code passe avant Open Food Facts
  const local = db.prepare("SELECT * FROM nutri_foods WHERE code = ? AND source IN ('perso','off') AND archived = 0 ORDER BY source = 'off' LIMIT 1").get(code);
  if (local) return { food: local };
  const data = await offFetch(`${OFF}/api/v2/product/${code}.json?fields=${OFF_FIELDS}`);
  const f = data && data.status !== 0 && fromOff({ ...data.product, code });
  if (f) return { food: insertFood(f) };
  const p = data && data.product;
  return { food: null, code, name: p ? String(p.product_name_fr || p.product_name || '').slice(0, 120) : '' };
}

// ---------------------------------------------------------------- photo d'un plat
/** Aliments de la base qui ressemblent à ce que l'IA a vu ; `pick` = celui dont les calories concordent. */
function matchPhotoItem(memberId, item) {
  const words = norm(item.search).split(' ').filter(Boolean);
  let found = [];
  while (words.length && !found.length) {
    found = searchFoods(memberId, words.join(' '));
    words.pop();
  }
  const close = (f) => Math.abs(f.kcal - item.kcal) <= Math.max(40, item.kcal * 0.3);
  const options = [...found.filter(close), ...found.filter((f) => !close(f))].slice(0, 6)
    .map((f) => ({ id: f.id, name: f.brand ? `${f.name} (${f.brand})` : f.name, emoji: f.emoji, kcal: f.kcal }));
  return {
    name: item.name, grams: item.grams, pick: found.some(close) ? options[0].id : null, options,
    ai: { kcal: item.kcal, protein: item.protein, carbs: item.carbs, fat: item.fat },
  };
}

/** Aliment estimé par l'IA : gardé dans la base pour pouvoir le reprendre ou en faire un plat. */
function aiFood(item, email) {
  const name = String(item.name || '').trim().slice(0, 120) || bad('Nom requis');
  const v = item.ai || {};
  const kcal = optNum(v.kcal, 950, 'Calories pour 100 g') ?? bad('Calories requises');
  const old = db.prepare("SELECT * FROM nutri_foods WHERE source = 'ia' AND search = ? AND archived = 0 AND ABS(kcal - ?) <= ?")
    .get(norm(name), kcal, Math.max(10, kcal * 0.1));
  if (old) return old;
  const f = { source: 'ia', name, kcal, emoji: emojiFor(norm(name), ''), created_by: email };
  ['protein', 'carbs', 'fat'].forEach((k) => { f[k] = optNum(v[k], 100, k); });
  return insertFood(f);
}

// ---------------------------------------------------------------- routes
const router = express.Router();

router.get('/state', wrap((req) => stateFor(me(req), day(req.query.day))));

router.post('/profile/preview', wrap((req) => { me(req); return calc.targets(calc.cleanProfile(req.body || {})); }));
router.put('/profile', wrap((req) => {
  const m = me(req);
  const p = calc.cleanProfile(req.body || {});
  const before = profileOf(m.id);
  saveProfile(m.id, p);
  if (!before || before.weight_kg !== p.weight_kg) {
    db.prepare('INSERT OR REPLACE INTO nutri_weights(member_id, day, kg) VALUES (?,?,?)').run(m.id, toKey(new Date()), p.weight_kg);
  }
  return stateFor(m, toKey(new Date()));
}));

router.put('/weight', wrap((req) => {
  const m = me(req);
  const p = profileOf(m.id) || bad('Remplissez d\'abord votre profil');
  const d = day(req.body?.day);
  const kg = optNum(req.body?.kg, 300, 'Poids');
  if (kg == null) db.prepare('DELETE FROM nutri_weights WHERE member_id = ? AND day = ?').run(m.id, d);
  else {
    if (kg < 35) bad('Poids : valeur à vérifier');
    db.prepare('INSERT OR REPLACE INTO nutri_weights(member_id, day, kg) VALUES (?,?,?)').run(m.id, d, kg);
  }
  const last = db.prepare('SELECT kg FROM nutri_weights WHERE member_id = ? ORDER BY day DESC LIMIT 1').get(m.id);
  if (last) saveProfile(m.id, { ...p, weight_kg: last.kg });    // les objectifs suivent la dernière pesée
  return stateFor(m, toKey(new Date()));
}));

router.get('/history', wrap((req) => {
  const m = me(req);
  const n = Math.min(365, Math.max(7, parseInt(req.query.days, 10) || 7));
  const today = toKey(new Date());
  const from = addDays(today, 1 - n);
  return {
    days: dailyRows(m.id, from, today),
    water: db.prepare('SELECT day, ml FROM nutri_water WHERE member_id = ? AND day >= ? ORDER BY day').all(m.id, from),
    weights: db.prepare('SELECT day, kg FROM nutri_weights WHERE member_id = ? ORDER BY day DESC LIMIT 60').all(m.id).reverse(),
  };
}));

router.get('/foods', wrap((req) => {
  const m = me(req);
  const q = String(req.query.q || '').slice(0, 80);
  return q.trim() ? { results: searchFoods(m.id, q) } : suggestions(m.id, String(req.query.meal || ''));
}));

router.get('/barcode/:code', wrap((req) => { me(req); return byBarcode(String(req.params.code)); }));

router.get('/online', wrap(async (req) => {
  me(req);
  const q = String(req.query.q || '').trim().slice(0, 80);
  if (q.length < 3) bad('Tapez au moins 3 lettres');
  return { results: await searchOnline(q) };
}));

router.post('/photo', wrap(async (req) => {
  const m = me(req);
  const image = String(req.body?.image || '').replace(/^data:image\/jpeg;base64,/, '');
  if (!/^\/9j\/[A-Za-z0-9+/]+=*$/.test(image)) bad('Photo illisible');
  if (!allow('photo', 10)) bad('Trop de photos d\'affilée : réessayez dans une minute');
  const seen = await vision.analyzePhoto(image, String(req.body?.hint || '').trim().slice(0, 200));
  return { dish: seen.dish, items: seen.items.map((i) => matchPhotoItem(m.id, i)) };
}));

router.post('/photo/add', wrap((req) => {
  const m = me(req);
  const b = req.body || {};
  const base = { member_id: m.id, day: day(b.day), meal: meal(b.meal) };
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length || items.length > 12) bad('Aucun aliment à ajouter');
  db.transaction(() => items.forEach((it) => {
    const f = it.food_id
      ? db.prepare('SELECT * FROM nutri_foods WHERE id = ?').get(Number(it.food_id)) || bad('Aliment inconnu')
      : aiFood(it, req.user.email);
    const grams = optNum(it.grams, 5000, `Quantité de « ${f.name} »`) || bad(`Quantité de « ${f.name} » requise`);
    insertEntry({ ...base, food_id: f.id, name: f.brand ? `${f.name} (${f.brand})` : f.name, emoji: f.emoji, grams, ...scaled(f, grams) });
  }))();
  return stateFor(m, base.day);
}));

function foodFromBody(b) {
  const name = String(b.name || '').trim().slice(0, 120) || bad('Nom requis');
  const kcal = optNum(b.kcal, 950, 'Calories pour 100 g');
  if (kcal == null) bad('Calories pour 100 g requises');
  const f = { name, kcal, brand: String(b.brand || '').trim().slice(0, 60) || null };
  NUTRIENTS.forEach((k) => { f[k] = optNum(b[k], 100, k); });
  f.portion_g = optNum(b.portion_g, 2000, 'Portion') || null;
  f.portion_label = f.portion_g ? '1 portion' : null;
  return f;
}

router.post('/foods', wrap((req) => {
  me(req);
  const b = req.body || {};
  const code = validBarcode(String(b.code || '')) ? String(b.code) : null;
  // produit trouvé par la recherche en ligne : on le garde dans la base
  if (b.source === 'off' && code) {
    const existing = db.prepare("SELECT * FROM nutri_foods WHERE source = 'off' AND code = ?").get(code);
    return existing || insertFood({ ...foodFromBody(b), source: 'off', code, emoji: '🛒', nutriscore: /^[a-e]$/.test(b.nutriscore || '') ? b.nutriscore : null });
  }
  if (code && db.prepare("SELECT 1 FROM nutri_foods WHERE source = 'perso' AND code = ? AND archived = 0").get(code)) bad('Ce code-barres a déjà une fiche');
  if (code) db.prepare("DELETE FROM nutri_foods WHERE source = 'perso' AND code = ? AND archived = 1").run(code);
  return insertFood({ ...foodFromBody(b), source: 'perso', code, emoji: '🏠', created_by: req.user.email });
}));

/** Valeurs d'un plat à partir de ses ingrédients [{ food_id, grams }], partagé en `servings` portions. */
function buildDish(b) {
  const name = String(b.name || '').trim().slice(0, 120) || bad('Donnez un nom au plat');
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length || items.length > 30) bad('Un plat contient de 1 à 30 ingrédients');
  const servings = optNum(b.servings ?? 1, 50, 'Nombre de parts') || 1;
  const get = db.prepare('SELECT * FROM nutri_foods WHERE id = ?');
  let weight = 0;
  let kcal = 0;
  const sum = {};
  const recipe = items.map((it) => {
    const f = get.get(Number(it.food_id)) || bad('Ingrédient inconnu');
    const grams = optNum(it.grams, 5000, `Quantité de « ${f.name} »`) || bad(`Quantité de « ${f.name} » requise`);
    weight += grams;
    kcal += (f.kcal * grams) / 100;
    NUTRIENTS.forEach((k) => { if (f[k] != null) sum[k] = (sum[k] || 0) + (f[k] * grams) / 100; });
    return { food_id: f.id, name: f.name, emoji: f.emoji, grams, kcal: f.kcal };
  });
  const dish = {
    name, kcal: Math.round((kcal / weight) * 1000) / 10, portion_g: n1(weight / servings), portion_label: 'portion',
    recipe: JSON.stringify({ servings, items: recipe }),
  };
  NUTRIENTS.forEach((k) => { dish[k] = sum[k] == null ? null : Math.round((sum[k] / weight) * 10000) / 100; });
  return dish;
}
const dishEmoji = (name) => { const e = emojiFor(norm(name), ''); return e === '🍽️' ? '🍲' : e; };

router.post('/dishes', wrap((req) => {
  me(req);
  const d = buildDish(req.body || {});
  return insertFood({ ...d, source: 'plat', emoji: dishEmoji(d.name), created_by: req.user.email });
}));

router.put('/dishes/:id', wrap((req) => {
  me(req);
  const old = db.prepare("SELECT id FROM nutri_foods WHERE id = ? AND source = 'plat' AND archived = 0").get(Number(req.params.id)) || bad('Plat introuvable');
  const d = buildDish(req.body || {});
  const row = { ...d, search: norm(d.name), emoji: dishEmoji(d.name) };
  db.prepare(`UPDATE nutri_foods SET ${Object.keys(row).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...row, id: old.id });
  return db.prepare('SELECT * FROM nutri_foods WHERE id = ?').get(old.id);
}));

router.delete('/foods/:id', wrap((req) => {
  me(req);
  const r = db.prepare("UPDATE nutri_foods SET archived = 1 WHERE id = ? AND source != 'ciqual'").run(Number(req.params.id));
  if (!r.changes) bad('Cet aliment ne peut pas être supprimé');
  return { ok: true };
}));

router.put('/foods/:id/favorite', wrap((req) => {
  const m = me(req);
  const f = db.prepare('SELECT id FROM nutri_foods WHERE id = ?').get(Number(req.params.id)) || bad('Aliment inconnu');
  if (req.body?.on) db.prepare('INSERT OR IGNORE INTO nutri_favorites(member_id, food_id) VALUES (?,?)').run(m.id, f.id);
  else db.prepare('DELETE FROM nutri_favorites WHERE member_id = ? AND food_id = ?').run(m.id, f.id);
  return { ok: true };
}));

const ENTRY_FIELDS = ['member_id', 'day', 'meal', 'food_id', 'name', 'emoji', 'grams', 'kcal', ...NUTRIENTS];
const insertEntry = (e) => db.prepare(`INSERT INTO nutri_entries(${ENTRY_FIELDS.join(',')}) VALUES (${ENTRY_FIELDS.map((k) => `@${k}`).join(',')})`)
  .run(Object.fromEntries(ENTRY_FIELDS.map((k) => [k, e[k] ?? null])));

function scaled(food, grams) {
  const r = grams / 100;
  const out = { kcal: n1(food.kcal * r) };
  NUTRIENTS.forEach((k) => { out[k] = food[k] == null ? null : n1(food[k] * r); });
  return out;
}

router.post('/entries', wrap((req) => {
  const m = me(req);
  const b = req.body || {};
  const base = { member_id: m.id, day: day(b.day), meal: meal(b.meal) };
  if (b.food_id) {
    const f = db.prepare('SELECT * FROM nutri_foods WHERE id = ?').get(Number(b.food_id)) || bad('Aliment inconnu');
    const grams = optNum(b.grams, 5000, 'Quantité');
    if (!grams) bad('Quantité requise');
    insertEntry({ ...base, food_id: f.id, name: f.brand ? `${f.name} (${f.brand})` : f.name, emoji: f.emoji, grams, ...scaled(f, grams) });
  } else {
    // saisie rapide : calories connues (restaurant, plat maison…)
    const kcal = optNum(b.kcal, 5000, 'Calories');
    if (kcal == null) bad('Calories requises');
    const e = { ...base, name: String(b.name || '').trim().slice(0, 120) || 'Saisie rapide', emoji: '⚡', kcal };
    NUTRIENTS.forEach((k) => { e[k] = optNum(b[k], 500, k); });
    insertEntry(e);
  }
  return stateFor(m, base.day);
}));

const myEntry = (m, id) => db.prepare('SELECT * FROM nutri_entries WHERE id = ? AND member_id = ?').get(Number(id), m.id) || bad('Ligne introuvable');

router.put('/entries/:id', wrap((req) => {
  const m = me(req);
  const e = myEntry(m, req.params.id);
  const b = req.body || {};
  const set = { meal: b.meal ? meal(b.meal) : e.meal, kcal: e.kcal, grams: e.grams };
  NUTRIENTS.forEach((k) => { set[k] = e[k]; });
  if (e.grams && b.grams != null) {
    const grams = optNum(b.grams, 5000, 'Quantité');
    if (!grams) bad('Quantité requise');
    const r = grams / e.grams;
    set.grams = grams; set.kcal = n1(e.kcal * r);
    NUTRIENTS.forEach((k) => { set[k] = e[k] == null ? null : n1(e[k] * r); });
  } else if (!e.grams && b.kcal != null) {
    set.kcal = optNum(b.kcal, 5000, 'Calories') ?? bad('Calories requises');
  }
  db.prepare(`UPDATE nutri_entries SET ${Object.keys(set).map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...set, id: e.id });
  return stateFor(m, e.day);
}));

router.delete('/entries/:id', wrap((req) => {
  const m = me(req);
  const e = myEntry(m, req.params.id);
  db.prepare('DELETE FROM nutri_entries WHERE id = ?').run(e.id);
  return stateFor(m, e.day);
}));

router.post('/copy', wrap((req) => {
  const m = me(req);
  const from = day(req.body?.from); const to = day(req.body?.to); const which = meal(req.body?.meal);
  const rows = db.prepare('SELECT * FROM nutri_entries WHERE member_id = ? AND day = ? AND meal = ? ORDER BY id').all(m.id, from, which);
  if (!rows.length) bad('Rien à recopier pour ce repas');
  db.transaction(() => rows.forEach((r) => insertEntry({ ...r, day: to })))();
  return stateFor(m, to);
}));

router.post('/water', wrap((req) => {
  const m = me(req);
  const d = day(req.body?.day);
  const delta = Math.round(Number(req.body?.delta));
  if (!Number.isFinite(delta) || Math.abs(delta) > 2000) bad('Quantité d\'eau à vérifier');
  db.prepare(`INSERT INTO nutri_water(member_id, day, ml) VALUES (@m, @d, MAX(0, @x))
    ON CONFLICT(member_id, day) DO UPDATE SET ml = MIN(10000, MAX(0, ml + @x))`).run({ m: m.id, d, x: delta });
  return stateFor(m, d);
}));

router.get('/export.csv', wrap((req, res) => {
  const m = me(req);
  const rows = db.prepare('SELECT * FROM nutri_entries WHERE member_id = ? ORDER BY day, id').all(m.id);
  const cell = (v) => {
    let s = v == null ? '' : String(v).replace('.', typeof v === 'number' ? ',' : '.');
    if (/^[=+\-@]/.test(s)) s = `'${s}`;              // pas de formule exécutée dans un tableur
    return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['jour', 'repas', 'aliment', 'grammes', 'kcal', 'proteines', 'glucides', 'lipides', 'fibres'];
  const lines = rows.map((r) => [r.day, r.meal, r.name, r.grams, r.kcal, r.protein, r.carbs, r.fat, r.fiber].map(cell).join(';'));
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="nutrition.csv"' });
  res.send(`﻿${head.join(';')}\n${lines.join('\n')}\n`);
}));

module.exports = { router, matchPhotoItem, aiFood, norm, searchFoods, fromOff, byBarcode, searchOnline, buildDish, importCiqual, stateFor, scaled };
