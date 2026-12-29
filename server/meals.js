'use strict';
/*
 * Module Repas & menus
 *  - catalogue d'aliments (saisons, rayons, portions) et de plats (assiettes composées + plats)
 *  - planning des repas (midi / soir) jour par jour, modèles de semaine
 *  - listes de courses partagées, nommées et réparties par magasin (générées depuis les menus, moins ce qu'on a déjà), et placard
 *  - affichage sur l'écran de la maison et dans le planning (réglables)
 *
 * Les suggestions (filtres, rotation des légumes / féculents / protéines) sont calculées côté
 * client à partir de GET /api/meals/state : le catalogue tient en quelques dizaines de Ko.
 */
const express = require('express');
const { db, getSetting, setSetting } = require('./db');
const { FOODS, DISHES, SHELVES, SPECIALS, COLLECTIONS } = require('./meals-data');

let broadcast = () => {};
function setBroadcast(fn) { broadcast = fn; }

// ---------------------------------------------------------------- schéma
db.exec(`
CREATE TABLE IF NOT EXISTS foods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🍽️',
  cat TEXT NOT NULL DEFAULT 'epicerie',     -- proteine | legumineuse | feculent | legume | fruit | cremerie | epicerie
  sub TEXT,                                 -- viande | volaille | poisson | oeuf | vege
  months TEXT,                              -- JSON [1..12] ou NULL = toute l'année
  portion REAL,                             -- quantité par personne
  unit TEXT NOT NULL DEFAULT 'g',
  shelf TEXT NOT NULL DEFAULT 'Divers',
  favorite INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_foods_name ON foods(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS dishes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT,                                -- NULL = assiette composée (nom calculé)
  emoji TEXT NOT NULL DEFAULT '🍽️',
  minutes INTEGER NOT NULL DEFAULT 30,
  effort INTEGER NOT NULL DEFAULT 1,        -- 1 pas prise de tête · 2 normal · 3 cuisine du dimanche
  healthy INTEGER NOT NULL DEFAULT 0,
  flex INTEGER NOT NULL DEFAULT 0,          -- accepte n'importe quelle protéine
  protein_id INTEGER REFERENCES foods(id) ON DELETE SET NULL,
  starch_id INTEGER REFERENCES foods(id) ON DELETE SET NULL,
  veg_ids TEXT NOT NULL DEFAULT '[]',
  extras TEXT NOT NULL DEFAULT '[]',        -- [[food_id, quantité par personne]]
  months TEXT,                              -- saison du plat (raclette…) ou NULL
  notes TEXT,
  favorite INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS meal_plan (
  date TEXT NOT NULL,
  slot TEXT NOT NULL,                       -- midi | soir
  kind TEXT NOT NULL DEFAULT 'dish',        -- dish | special | text
  dish_id INTEGER REFERENCES dishes(id) ON DELETE SET NULL,
  special TEXT,
  title TEXT,                               -- texte libre ou nom figé
  emoji TEXT,
  protein_id INTEGER REFERENCES foods(id) ON DELETE SET NULL,
  starch_id INTEGER REFERENCES foods(id) ON DELETE SET NULL,
  veg_ids TEXT NOT NULL DEFAULT '[]',
  servings INTEGER,
  note TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (date, slot)
);

CREATE TABLE IF NOT EXISTS meal_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '📋',
  days TEXT NOT NULL,                       -- JSON { "0": { "midi": entrée, "soir": entrée }, … } 0 = lundi
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shopping_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT,
  qty REAL,
  unit TEXT,
  shelf TEXT NOT NULL DEFAULT 'Divers',
  food_id INTEGER REFERENCES foods(id) ON DELETE SET NULL,
  note TEXT,
  checked INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL DEFAULT 'manuel',    -- manuel | menu
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  checked_at TEXT
);

CREATE TABLE IF NOT EXISTS shopping_lists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🛒',
  by_store INTEGER NOT NULL DEFAULT 1,      -- 0 = liste simple, sans magasins (pharmacie, cadeaux…)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS stores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  emoji TEXT NOT NULL DEFAULT '🏬',
  color TEXT NOT NULL DEFAULT '#3b82f6',
  shelves TEXT NOT NULL DEFAULT '[]'        -- JSON : rayons achetés ici d'habitude (un rayon = un seul magasin)
);

-- dernier magasin choisi à la main pour un article ; store_id NULL = « n'importe où »
CREATE TABLE IF NOT EXISTS store_memory (
  name_key TEXT PRIMARY KEY,
  store_id INTEGER REFERENCES stores(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS pantry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  emoji TEXT,
  food_id INTEGER REFERENCES foods(id) ON DELETE SET NULL,
  qty REAL,
  unit TEXT,
  location TEXT NOT NULL DEFAULT 'placard', -- frigo | congelo | placard
  expires_on TEXT,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

const parseMonths = (s) => {
  if (!s) return null;
  const [a, b] = s.split('-').map(Number);
  const out = [];
  for (let m = a; ; m = (m % 12) + 1) { out.push(m); if (m === b) break; }
  return out;
};

// v4 : collections « Envie de… » sur les plats
if (!db.prepare('PRAGMA table_info(dishes)').all().some((c) => c.name === 'tags')) {
  db.exec("ALTER TABLE dishes ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
}
// v10.5 : plusieurs listes, réparties par magasin
if (!db.prepare('PRAGMA table_info(shopping_items)').all().some((c) => c.name === 'list_id')) {
  db.exec(`ALTER TABLE shopping_items ADD COLUMN list_id INTEGER REFERENCES shopping_lists(id) ON DELETE CASCADE;
    ALTER TABLE shopping_items ADD COLUMN store_id INTEGER REFERENCES stores(id) ON DELETE SET NULL;`);
}
const TAG_KEYS = new Set(COLLECTIONS.map((c) => c.key));
const tagList = (g) => (Array.isArray(g) ? g : String(g || '').split(/[\s,]+/)).filter((t) => TAG_KEYS.has(t))
  .filter((t, i, a) => a.indexOf(t) === i);

/*
 * Catalogue : ajout incrémental. Chaque aliment / plat du catalogue livré n'est inséré qu'une fois
 * (clés mémorisées dans le réglage meals_catalog) : une mise à jour ajoute les nouveautés sans
 * toucher à ce que vous avez modifié, et un plat masqué ou renommé ne revient pas.
 */
const normKey = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
/** Clé d'un article de courses : « Tomates » et « tomate » sont le même produit. */
const itemKey = (s) => normKey(s).split(/\s+/).map((w) => (w.length > 3 ? w.replace(/[sx]$/, '') : w)).join(' ');
const dishKey = (name, p, f, l) => (name ? `d:${normKey(name)}` : `c:${[p, f, ...(l || [])].map(normKey).join('|')}`);

function seed() {
  const seeded = new Set(getSetting('meals_catalog', []));
  const legacy = seeded.size === 0 && db.prepare('SELECT COUNT(*) AS n FROM dishes').get().n > 0; // base v3
  let nf = 0; let nd = 0; let nt = 0;
  db.transaction(() => {
    const byName = () => new Map(db.prepare('SELECT id, name FROM foods').all().map((r) => [normKey(r.name), r.id]));
    let ids = byName();
    const insF = db.prepare('INSERT INTO foods (name, emoji, cat, sub, months, portion, unit, shelf) VALUES (?,?,?,?,?,?,?,?)');
    for (const [name, emoji, cat, sub, months, portion, unit, shelf] of FOODS) {
      const k = `f:${normKey(name)}`;
      if (seeded.has(k)) continue;
      seeded.add(k);
      if (ids.has(normKey(name))) continue;
      const m = parseMonths(months);
      ids.set(normKey(name), insF.run(name, emoji, cat, sub || null, m ? JSON.stringify(m) : null, portion, unit, shelf).lastInsertRowid);
      nf++;
    }
    ids = byName();
    const id = (n) => (n == null ? null : ids.get(normKey(n)));
    const nameOf = new Map([...ids].map(([n, i]) => [i, n]));
    // plats déjà en base, indexés par clé (nom, ou composition pour les assiettes)
    const existing = new Map();
    for (const r of db.prepare('SELECT id, name, protein_id, starch_id, veg_ids, tags, notes FROM dishes').all()) {
      existing.set(dishKey(r.name, nameOf.get(r.protein_id), nameOf.get(r.starch_id), J(r.veg_ids, []).map((v) => nameOf.get(v))), r);
    }
    const insD = db.prepare(`INSERT INTO dishes (name, emoji, minutes, effort, healthy, flex, protein_id, starch_id, veg_ids, extras, months, tags, notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const upTags = db.prepare('UPDATE dishes SET tags = ?, notes = COALESCE(notes, ?) WHERE id = ?');
    for (const d of DISHES) {
      const k = dishKey(d.n, d.p, d.f, d.l);
      if (seeded.has(k)) continue;
      const refs = [d.p, d.f, ...(d.l || []), ...(d.plus || []).map((x) => x[0])].filter((x) => x != null);
      const missing = refs.filter((n) => !id(n));
      if (missing.length) { console.warn(`[repas] plat « ${d.n || k} » ignoré : aliment(s) introuvable(s) ${missing.join(', ')}`); continue; }
      seeded.add(k);
      const tags = JSON.stringify(tagList(d.g));
      const row = existing.get(k);
      if (row) { // plat déjà là (base v3) : on lui ajoute ses collections s'il n'en a pas
        if (row.tags === '[]' && tags !== '[]') { upTags.run(tags, d.no || null, row.id); nt++; }
        continue;
      }
      const m = parseMonths(d.s);
      insD.run(d.n, d.e, d.t, d.x, d.h ? 1 : 0, d.flex ? 1 : 0, id(d.p), id(d.f), JSON.stringify((d.l || []).map(id)),
        JSON.stringify((d.plus || []).map(([n, q]) => [id(n), q])), m ? JSON.stringify(m) : null, tags, d.no || null);
      nd++;
    }
    setSetting('meals_catalog', [...seeded]);
  })();
  if (nf || nd || nt) console.log(`[repas] catalogue : +${nf} aliments, +${nd} plats${nt ? `, ${nt} plats étiquetés` : ''}${legacy ? ' (mise à jour v4)' : ''}`);
  return { foods: nf, dishes: nd, tagged: nt };
}

// ---------------------------------------------------------------- réglages
const DEFAULT_SLOTS = { midi: [0, 3, 6], soir: [0, 1, 2, 3, 4, 5, 6] }; // jours (0 = dimanche) : midi en semaine = cantine
function mealSettings() {
  return {
    enabled: getSetting('meals_enabled', true),
    on_display: getSetting('meals_on_display', true),
    in_planning: getSetting('meals_in_planning', false),
    slots: getSetting('meal_slots', DEFAULT_SLOTS),
    times: getSetting('meal_times', { midi: '12:00', soir: '19:00' }),
    servings: getSetting('meal_servings', 4),
    last_generated: getSetting('meal_last_generated', null),
  };
}

// ---------------------------------------------------------------- validation
class BadRequest extends Error {}
const bad = (m) => { throw new BadRequest(m); };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const SLOTS = ['midi', 'soir'];
const str = (v, max = 200) => (v == null ? null : String(v).trim().slice(0, max) || null);
const date = (v, req = true) => (v && DATE_RE.test(v) ? v : (req ? bad(`Date invalide : ${v}`) : null));
const num = (v) => {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : bad(`Nombre invalide : ${v}`);
};
const idOrNull = (v) => (v == null || v === '' ? null : Number.isInteger(Number(v)) ? Number(v) : bad('Identifiant invalide'));
const idList = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isInteger).slice(0, 8) : []);
const monthsField = (v) => {
  if (!Array.isArray(v) || !v.length || v.length >= 12) return null;
  const m = [...new Set(v.map(Number).filter((x) => x >= 1 && x <= 12))];
  return m.length ? JSON.stringify(m) : null;
};
const J = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };

const wrap = (fn) => (req, res) => {
  try {
    const out = fn(req, res);
    if (!res.headersSent) res.status(req.method === 'POST' ? 201 : 200).json(out);
  } catch (e) {
    if (e instanceof BadRequest) return res.status(400).json({ error: e.message });
    if (/UNIQUE/.test(e.message)) return res.status(400).json({ error: 'Ce nom existe déjà' });
    console.error('[repas]', e);
    res.status(500).json({ error: e.message || 'Erreur serveur' });
  }
};

seed(); // après les utilitaires (J…)

// ---------------------------------------------------------------- sorties
const foodOut = (f) => f && { ...f, months: J(f.months, null), favorite: !!f.favorite, archived: !!f.archived };
const dishOut = (d) => d && { ...d, veg_ids: J(d.veg_ids, []), extras: J(d.extras, []), months: J(d.months, null), tags: J(d.tags, []),
  healthy: !!d.healthy, flex: !!d.flex, favorite: !!d.favorite, archived: !!d.archived };
const planOut = (p) => p && { ...p, veg_ids: J(p.veg_ids, []) };
const tplOut = (t) => t && { ...t, days: J(t.days, {}) };
const foodById = (id) => (id ? db.prepare('SELECT * FROM foods WHERE id = ?').get(id) : null);

/** Nom lisible d'un repas planifié : nom du plat, sinon « Poulet, riz & haricots verts ». */
function describe(entry) {
  if (!entry) return null;
  if (entry.kind === 'special') {
    const s = SPECIALS.find((x) => x.key === entry.special) || { e: '🍴', n: entry.title || 'Repas' };
    return { emoji: entry.emoji || s.e, title: entry.title || s.n, sub: '' };
  }
  if (entry.kind === 'text') return { emoji: entry.emoji || '🍽️', title: entry.title || 'Repas', sub: '' };
  const dish = entry.dish_id ? db.prepare('SELECT * FROM dishes WHERE id = ?').get(entry.dish_id) : null;
  const parts = [entry.protein_id, entry.starch_id, ...J(entry.veg_ids, entry.veg_ids || [])]
    .map((id) => foodById(id)).filter(Boolean);
  const names = parts.map((f, i) => (i ? f.name.toLowerCase() : f.name));
  const auto = names.length > 1 ? `${names.slice(0, -1).join(', ')} & ${names.at(-1)}` : names[0] || 'Repas';
  const title = entry.title || (dish && dish.name) || auto;
  return { emoji: entry.emoji || (dish && dish.name ? dish.emoji : (parts[0] && parts[0].emoji)) || '🍽️', title,
    sub: title === auto ? '' : parts.map((f) => f.emoji).join('') };
}

// ---------------------------------------------------------------- listes et magasins
const shoppingLists = () => db.prepare('SELECT * FROM shopping_lists ORDER BY id').all().map((l) => ({ ...l, by_store: !!l.by_store }));
const stores = () => db.prepare('SELECT * FROM stores ORDER BY id').all().map((s) => ({ ...s, shelves: J(s.shelves, []) }));
const listById = (id) => shoppingLists().find((l) => l.id === Number(id));
/** Liste visée par une requête ; sans précision (appli pas encore rechargée), la première. */
const listOf = (id) => (id == null ? shoppingLists()[0] : listById(id) || bad('Cette liste n\'existe plus'));
const storeOf = (id) => {
  if (id == null || id === '') return null;
  return (stores().find((s) => s.id === Number(id)) || bad('Ce magasin n\'existe plus')).id;
};
const memoryOf = (name) => db.prepare('SELECT store_id FROM store_memory WHERE name_key = ?').get(itemKey(name));
const remember = (name, storeId) => db.prepare(`INSERT INTO store_memory (name_key, store_id) VALUES (?, ?)
  ON CONFLICT(name_key) DO UPDATE SET store_id = excluded.store_id`).run(itemKey(name), storeId);

/** Magasin d'un article : le dernier choisi à la main, sinon celui du rayon, sinon null (n'importe où). */
function guessStore(name, shelf) {
  const m = memoryOf(name);
  if (m) return m.store_id;
  return stores().find((s) => s.shelves.includes(shelf))?.id ?? null;
}
/** Répartit les articles restant à acheter, sans toucher à ceux placés à la main. */
function assignStores() {
  const up = db.prepare('UPDATE shopping_items SET store_id = ? WHERE id = ?');
  const rows = db.prepare(`SELECT i.* FROM shopping_items i JOIN shopping_lists l ON l.id = i.list_id
    WHERE i.checked = 0 AND l.by_store = 1`).all();
  for (const it of rows) {
    if (it.store_id != null && memoryOf(it.name)) continue;
    up.run(guessStore(it.name, it.shelf), it.id);
  }
}
/** Première ouverture : une liste, Carrefour et Grand Frais, et les articles déjà notés rangés dedans. */
function setupShopping() {
  db.transaction(() => {
    if (!getSetting('shopping_setup', false)) {
      const ins = db.prepare('INSERT OR IGNORE INTO stores (name, emoji, color, shelves) VALUES (?,?,?,?)');
      const fresh = ['Fruits & légumes'];
      ins.run('Carrefour', '🏬', '#3b82f6', JSON.stringify(SHELVES.map((s) => s[0]).filter((s) => !fresh.includes(s))));
      ins.run('Grand Frais', '🥬', '#16a34a', JSON.stringify(fresh));
      setSetting('shopping_setup', true);
    }
    if (!shoppingLists().length) db.prepare("INSERT INTO shopping_lists (name, emoji) VALUES ('Courses', '🛒')").run();
    if (db.prepare('UPDATE shopping_items SET list_id = ? WHERE list_id IS NULL').run(shoppingLists()[0].id).changes) assignStores();
  })();
}
setupShopping();

// ---------------------------------------------------------------- liste de courses
const UNIT_STEPS = { g: [[100, 10], [1000, 50], [Infinity, 100]], ml: [[100, 10], [1000, 50], [Infinity, 100]] };
function roundQty(q, unit) {
  if (q == null || unit === 'pincée') return null;
  const steps = UNIT_STEPS[unit];
  if (steps) {
    const st = steps.find(([lim]) => q <= lim)[1];
    return Math.max(st, Math.ceil(q / st - 1e-9) * st);
  }
  if (q <= 0) return 0;
  return q < 1 ? Math.ceil(q * 2 - 1e-9) / 2 : Math.ceil(q - 1e-9); // demi-baguette, sinon entier
}
const DAYS_SHORT = ['dim', 'lun', 'mar', 'mer', 'jeu', 'ven', 'sam'];

/** Ingrédients des repas planifiés entre from et to (inclus), moins ce qu'il y a au placard. */
function computeShopping(from, to) {
  const def = mealSettings().servings;
  const plan = db.prepare("SELECT * FROM meal_plan WHERE date BETWEEN ? AND ? AND kind = 'dish' ORDER BY date, slot DESC").all(from, to);
  const acc = new Map();
  const add = (foodId, perPerson, servings, label) => {
    const f = foodById(foodId);
    if (!f) return;
    const k = `${f.id}|${f.unit}`;
    const cur = acc.get(k) || { food_id: f.id, name: f.name, emoji: f.emoji, shelf: f.shelf, unit: f.unit, raw: 0, meals: [] };
    cur.raw += (perPerson ?? f.portion ?? 0) * servings;
    if (!cur.meals.includes(label)) cur.meals.push(label);
    acc.set(k, cur);
  };
  for (const p of plan) {
    const servings = p.servings || def;
    const d = new Date(`${p.date}T12:00:00`);
    const label = `${DAYS_SHORT[d.getDay()]} ${p.slot}`;
    if (p.protein_id) add(p.protein_id, null, servings, label);
    if (p.starch_id) add(p.starch_id, null, servings, label);
    const veg = J(p.veg_ids, []);
    const factor = veg.length <= 1 ? 1 : 1.3 / veg.length; // plusieurs légumes : portions partagées
    for (const v of veg) { const f = foodById(v); if (f) add(v, (f.portion || 0) * factor, servings, label); }
    const dish = p.dish_id ? db.prepare('SELECT extras FROM dishes WHERE id = ?').get(p.dish_id) : null;
    for (const [fid, q] of J(dish && dish.extras, [])) add(fid, q, servings, label);
  }
  const pantry = db.prepare('SELECT food_id, unit, SUM(qty) AS qty, COUNT(*) AS n FROM pantry WHERE food_id IS NOT NULL GROUP BY food_id, unit').all();
  const have = new Map(pantry.map((r) => [`${r.food_id}|${r.unit}`, r]));
  const out = [];
  for (const [k, it] of acc) {
    const h = have.get(k);
    const inPantry = h ? (h.qty == null ? Infinity : h.qty) : 0; // présent sans quantité = « on en a »
    const missing = it.raw - inPantry;
    const qty = it.unit === 'pincée' ? null : roundQty(Math.max(0, missing), it.unit);
    out.push({ food_id: it.food_id, name: it.name, emoji: it.emoji, shelf: it.shelf, unit: it.unit === 'pincée' ? null : it.unit,
      qty, needed: roundQty(it.raw, it.unit), have: h ? (h.qty ?? true) : null, covered: !!h && missing <= 0, meals: it.meals, store_id: guessStore(it.name, it.shelf) });
  }
  const order = SHELVES.map((s) => s[0]);
  return out.sort((a, b) => order.indexOf(a.shelf) - order.indexOf(b.shelf) || a.name.localeCompare(b.name, 'fr'));
}

/**
 * Ajoute à une liste en fusionnant avec un article identique non coché. Un article sans store_id va
 * dans son magasin habituel ; un store_id donné est un choix à la main, retenu pour la prochaine fois.
 */
function addShopping(items, email, source = 'manuel', listId = null) {
  const list = listOf(listId);
  const added = [];
  const catalog = db.prepare('SELECT * FROM foods WHERE archived = 0').all();
  const findSame = db.prepare(`SELECT * FROM shopping_items WHERE checked = 0 AND list_id = @list_id AND (@any_store OR store_id IS @store_id) AND ((food_id IS NOT NULL AND food_id = @food_id)
    OR (food_id IS NULL AND name = @name COLLATE NOCASE)) AND IFNULL(unit,'') = IFNULL(@unit,'') LIMIT 1`);
  const ins = db.prepare(`INSERT INTO shopping_items (name, emoji, qty, unit, shelf, food_id, note, source, created_by, list_id, store_id)
    VALUES (@name,@emoji,@qty,@unit,@shelf,@food_id,@note,@source,@created_by,@list_id,@store_id)`);
  db.transaction(() => {
    for (const raw of items) {
      const food = raw.food_id ? foodById(Number(raw.food_id))
        : catalog.find((f) => normKey(f.name) === normKey(raw.name)) || catalog.find((f) => itemKey(f.name) === itemKey(raw.name));
      const it = {
        name: str(raw.name, 80) || (food && food.name) || bad('Nom requis'),
        emoji: str(raw.emoji, 16) || (food && food.emoji) || null,
        qty: num(raw.qty),
        unit: str(raw.unit, 16) ?? (raw.qty != null && food ? food.unit : null),
        shelf: str(raw.shelf, 40) || (food && food.shelf) || 'Divers',
        food_id: food ? food.id : null,
        note: str(raw.note, 120),
        source, created_by: email,
      };
      if (food) it.name = food.name;
      const chosen = list.by_store && raw.store_id !== undefined;
      Object.assign(it, { list_id: list.id, any_store: chosen ? 0 : 1,
        store_id: chosen ? storeOf(raw.store_id) : list.by_store ? guessStore(it.name, it.shelf) : null });
      if (chosen) remember(it.name, it.store_id);
      const same = findSame.get(it);
      if (same) {
        const qty = same.qty == null && it.qty == null ? null : (same.qty || 0) + (it.qty || 0);
        db.prepare('UPDATE shopping_items SET qty = ? WHERE id = ?').run(qty, same.id);
        added.push(same.id);
      } else added.push(ins.run(it).lastInsertRowid);
    }
  })();
  return added.map((id) => itemOut(db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(id)));
}
const itemOut = (s) => ({ ...s, checked: !!s.checked });

// ---------------------------------------------------------------- routes
const router = express.Router();

/** Jours « riches en fer » (règles en cours / prévues, module Santé → Cycle) */
function ironSafe() {
  try { return require('./care').ironInfo(); } catch (e) { console.error('[repas] fer', e.message); return { dates: [], who: [] }; }
}

router.get('/state', wrap(() => {
  const since = new Date(Date.now() - 45 * 864e5).toLocaleDateString('sv-SE');
  return {
    settings: mealSettings(),
    shelves: SHELVES,
    specials: SPECIALS,
    collections: COLLECTIONS,
    iron: ironSafe(),
    foods: db.prepare('SELECT * FROM foods ORDER BY name COLLATE NOCASE').all().map(foodOut),
    dishes: db.prepare('SELECT * FROM dishes ORDER BY name COLLATE NOCASE').all().map(dishOut),
    plan: db.prepare('SELECT * FROM meal_plan WHERE date >= ? ORDER BY date, slot DESC').all(since).map(planOut),
    templates: db.prepare('SELECT * FROM meal_templates ORDER BY name COLLATE NOCASE').all().map(tplOut),
    shopping: db.prepare('SELECT * FROM shopping_items ORDER BY checked, shelf, name COLLATE NOCASE').all().map(itemOut),
    lists: shoppingLists(),
    stores: stores(),
    pantry: db.prepare('SELECT * FROM pantry ORDER BY location, name COLLATE NOCASE').all(),
  };
}));

// repas du moment pour la page Aujourd'hui
router.get('/today', wrap(() => displayMeals(new Date(), true) || []));

router.put('/settings', wrap((req) => {
  const b = req.body || {};
  for (const k of ['enabled', 'on_display', 'in_planning']) if (k in b) setSetting(`meals_${k}`, !!b[k]);
  if (b.slots) {
    const s = {};
    for (const slot of SLOTS) s[slot] = [...new Set((b.slots[slot] || []).map(Number).filter((d) => d >= 0 && d <= 6))].sort();
    setSetting('meal_slots', s);
  }
  if (b.times) {
    const t = mealSettings().times;
    for (const slot of SLOTS) if (TIME_RE.test(b.times[slot] || '')) t[slot] = b.times[slot];
    setSetting('meal_times', t);
  }
  if ('servings' in b) setSetting('meal_servings', Math.min(20, Math.max(1, Math.round(num(b.servings) || 4))));
  broadcast('meals', req.user.email);
  return mealSettings();
}));

// --- aliments
function foodFields(b, cur = {}) {
  const m = { ...cur, ...b };
  const cats = ['proteine', 'legumineuse', 'feculent', 'legume', 'fruit', 'cremerie', 'epicerie'];
  return {
    name: str(m.name, 60) || bad('Nom requis'),
    emoji: str(m.emoji, 16) || '🍽️',
    cat: cats.includes(m.cat) ? m.cat : 'epicerie',
    sub: ['viande', 'volaille', 'poisson', 'oeuf', 'vege'].includes(m.sub) ? m.sub : null,
    months: Array.isArray(m.months) ? monthsField(m.months) : (typeof m.months === 'string' ? m.months : null),
    portion: num(m.portion),
    unit: str(m.unit, 16) || 'g',
    shelf: str(m.shelf, 40) || 'Divers',
    favorite: m.favorite ? 1 : 0,
    archived: m.archived ? 1 : 0,
  };
}
router.post('/foods', wrap((req) => {
  const f = foodFields(req.body || {});
  const r = db.prepare(`INSERT INTO foods (name, emoji, cat, sub, months, portion, unit, shelf, favorite)
    VALUES (@name,@emoji,@cat,@sub,@months,@portion,@unit,@shelf,@favorite)`).run(f);
  broadcast('meals', req.user.email);
  return foodOut(foodById(r.lastInsertRowid));
}));
router.put('/foods/:id', wrap((req) => {
  const cur = foodById(Number(req.params.id)) || bad('Aliment introuvable');
  const f = { ...foodFields(req.body || {}, cur), id: cur.id };
  db.prepare(`UPDATE foods SET name=@name, emoji=@emoji, cat=@cat, sub=@sub, months=@months, portion=@portion, unit=@unit,
    shelf=@shelf, favorite=@favorite, archived=@archived WHERE id=@id`).run(f);
  broadcast('meals', req.user.email);
  return foodOut(foodById(cur.id));
}));
router.delete('/foods/:id', wrap((req) => {
  db.prepare('UPDATE foods SET archived = 1 WHERE id = ?').run(Number(req.params.id)); // conservé pour l'historique
  broadcast('meals', req.user.email);
  return { ok: true };
}));

// --- plats
function dishFields(b, cur = {}) {
  const m = { ...cur, ...b };
  const extras = (Array.isArray(m.extras) ? m.extras : J(m.extras, []))
    .filter((x) => Array.isArray(x) && Number.isInteger(Number(x[0]))).slice(0, 20).map(([id, q]) => [Number(id), num(q)]);
  const veg = Array.isArray(m.veg_ids) ? m.veg_ids : J(m.veg_ids, []);
  return {
    name: str(m.name, 80),
    emoji: str(m.emoji, 16) || '🍽️',
    minutes: Math.min(600, Math.max(1, Math.round(num(m.minutes) || 30))),
    effort: [1, 2, 3].includes(Number(m.effort)) ? Number(m.effort) : 1,
    healthy: m.healthy ? 1 : 0,
    flex: m.flex ? 1 : 0,
    protein_id: idOrNull(m.protein_id),
    starch_id: idOrNull(m.starch_id),
    veg_ids: JSON.stringify(idList(veg)),
    extras: JSON.stringify(extras),
    months: Array.isArray(m.months) ? monthsField(m.months) : (typeof m.months === 'string' ? m.months : null),
    notes: str(m.notes, 2000),
    tags: JSON.stringify(tagList(Array.isArray(m.tags) ? m.tags : J(m.tags, []))),
    favorite: m.favorite ? 1 : 0,
    archived: m.archived ? 1 : 0,
  };
}
router.post('/dishes', wrap((req) => {
  const d = dishFields(req.body || {});
  if (!d.name && !d.protein_id && !d.starch_id) bad('Donne un nom au plat');
  const r = db.prepare(`INSERT INTO dishes (name, emoji, minutes, effort, healthy, flex, protein_id, starch_id, veg_ids, extras, months, notes, tags, favorite)
    VALUES (@name,@emoji,@minutes,@effort,@healthy,@flex,@protein_id,@starch_id,@veg_ids,@extras,@months,@notes,@tags,@favorite)`).run(d);
  broadcast('meals', req.user.email);
  return dishOut(db.prepare('SELECT * FROM dishes WHERE id = ?').get(r.lastInsertRowid));
}));
router.put('/dishes/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM dishes WHERE id = ?').get(Number(req.params.id)) || bad('Plat introuvable');
  const d = { ...dishFields(req.body || {}, cur), id: cur.id };
  db.prepare(`UPDATE dishes SET name=@name, emoji=@emoji, minutes=@minutes, effort=@effort, healthy=@healthy, flex=@flex,
    protein_id=@protein_id, starch_id=@starch_id, veg_ids=@veg_ids, extras=@extras, months=@months, notes=@notes, tags=@tags,
    favorite=@favorite, archived=@archived WHERE id=@id`).run(d);
  broadcast('meals', req.user.email);
  return dishOut(db.prepare('SELECT * FROM dishes WHERE id = ?').get(cur.id));
}));
router.delete('/dishes/:id', wrap((req) => {
  db.prepare('UPDATE dishes SET archived = 1 WHERE id = ?').run(Number(req.params.id));
  broadcast('meals', req.user.email);
  return { ok: true };
}));

// --- planning
function planFields(b) {
  const kind = ['dish', 'special', 'text'].includes(b.kind) ? b.kind : 'dish';
  const f = {
    kind,
    dish_id: kind === 'dish' ? idOrNull(b.dish_id) : null,
    special: kind === 'special' ? (SPECIALS.some((s) => s.key === b.special) ? b.special : bad('Type inconnu')) : null,
    title: str(b.title, 120),
    emoji: str(b.emoji, 16),
    protein_id: kind === 'dish' ? idOrNull(b.protein_id) : null,
    starch_id: kind === 'dish' ? idOrNull(b.starch_id) : null,
    veg_ids: JSON.stringify(kind === 'dish' ? idList(b.veg_ids) : []),
    servings: b.servings ? Math.min(30, Math.max(1, Math.round(num(b.servings)))) : null,
    note: str(b.note, 300),
  };
  if (kind === 'text' && !f.title) bad('Texte requis');
  if (kind === 'dish' && !f.dish_id && !f.protein_id && !f.starch_id && f.veg_ids === '[]' && !f.title) bad('Repas vide');
  return f;
}
const upsertPlan = db.prepare(`INSERT INTO meal_plan (date, slot, kind, dish_id, special, title, emoji, protein_id, starch_id, veg_ids, servings, note, updated_by, updated_at)
  VALUES (@date,@slot,@kind,@dish_id,@special,@title,@emoji,@protein_id,@starch_id,@veg_ids,@servings,@note,@updated_by,datetime('now'))
  ON CONFLICT(date, slot) DO UPDATE SET kind=excluded.kind, dish_id=excluded.dish_id, special=excluded.special, title=excluded.title,
    emoji=excluded.emoji, protein_id=excluded.protein_id, starch_id=excluded.starch_id, veg_ids=excluded.veg_ids,
    servings=excluded.servings, note=excluded.note, updated_by=excluded.updated_by, updated_at=excluded.updated_at`);
const slotOf = (s) => (SLOTS.includes(s) ? s : bad('Repas invalide (midi ou soir)'));

const notifier = require('./notify');
const mealLabel = (d, s) => `${new Date(`${d}T12:00`).toLocaleDateString('fr-FR', { weekday: 'long' })} ${s}`;
router.put('/plan/:date/:slot', wrap((req) => {
  const row = { ...planFields(req.body || {}), date: date(req.params.date), slot: slotOf(req.params.slot), updated_by: req.user.email };
  upsertPlan.run(row);
  broadcast('meals', req.user.email);
  notifier.fire('meals', req.user.email, mealLabel(row.date, row.slot));
  return planOut(db.prepare('SELECT * FROM meal_plan WHERE date = ? AND slot = ?').get(row.date, row.slot));
}));
router.delete('/plan/:date/:slot', wrap((req) => {
  db.prepare('DELETE FROM meal_plan WHERE date = ? AND slot = ?').run(date(req.params.date), slotOf(req.params.slot));
  broadcast('meals', req.user.email);
  notifier.fire('meals', req.user.email, mealLabel(req.params.date, req.params.slot));
  return { ok: true };
}));
// plusieurs repas d'un coup : « compléter la semaine », appliquer un modèle. mode fill = ne touche pas aux repas déjà prévus
router.post('/plan/bulk', wrap((req) => {
  const entries = Array.isArray(req.body.entries) ? req.body.entries.slice(0, 62) : bad('Liste requise');
  const fill = req.body.mode !== 'replace';
  const exists = db.prepare('SELECT 1 FROM meal_plan WHERE date = ? AND slot = ?');
  let n = 0;
  db.transaction(() => {
    for (const e of entries) {
      const d = date(e.date); const s = slotOf(e.slot);
      if (fill && exists.get(d, s)) continue;
      upsertPlan.run({ ...planFields(e), date: d, slot: s, updated_by: req.user.email });
      n++;
    }
  })();
  broadcast('meals', req.user.email);
  if (n) notifier.fire('meals', req.user.email, `${n} repas ajoutés`);
  return { added: n, plan: db.prepare('SELECT * FROM meal_plan WHERE date >= ? ORDER BY date').all(entries.length ? entries.map((e) => e.date).sort()[0] : '9999').map(planOut) };
}));
router.delete('/plan', wrap((req) => {
  const r = db.prepare('DELETE FROM meal_plan WHERE date BETWEEN ? AND ?').run(date(req.query.from), date(req.query.to));
  broadcast('meals', req.user.email);
  return { removed: r.changes };
}));

// --- modèles de semaine
const PLAN_KEYS = ['kind', 'dish_id', 'special', 'title', 'emoji', 'protein_id', 'starch_id', 'veg_ids', 'servings', 'note'];
router.post('/templates', wrap((req) => {
  const from = date(req.body.from);
  const days = {};
  const rows = db.prepare("SELECT * FROM meal_plan WHERE date BETWEEN ? AND date(?, '+6 days')").all(from, from);
  if (!rows.length) bad('Cette semaine est vide');
  for (const r of rows) {
    const i = Math.round((new Date(`${r.date}T12:00:00`) - new Date(`${from}T12:00:00`)) / 864e5);
    days[i] = days[i] || {};
    days[i][r.slot] = Object.fromEntries(PLAN_KEYS.map((k) => [k, k === 'veg_ids' ? J(r[k], []) : r[k]]));
  }
  const name = str(req.body.name, 60) || bad('Nom requis');
  const r = db.prepare('INSERT INTO meal_templates (name, emoji, days) VALUES (?,?,?)').run(name, str(req.body.emoji, 16) || '📋', JSON.stringify(days));
  broadcast('meals', req.user.email);
  return tplOut(db.prepare('SELECT * FROM meal_templates WHERE id = ?').get(r.lastInsertRowid));
}));
router.put('/templates/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM meal_templates WHERE id = ?').get(Number(req.params.id)) || bad('Modèle introuvable');
  db.prepare('UPDATE meal_templates SET name = ?, emoji = ? WHERE id = ?')
    .run(str(req.body.name, 60) || cur.name, str(req.body.emoji, 16) || cur.emoji, cur.id);
  broadcast('meals', req.user.email);
  return tplOut(db.prepare('SELECT * FROM meal_templates WHERE id = ?').get(cur.id));
}));
router.delete('/templates/:id', wrap((req) => {
  db.prepare('DELETE FROM meal_templates WHERE id = ?').run(Number(req.params.id));
  broadcast('meals', req.user.email);
  return { ok: true };
}));

// --- liste de courses
// pastille du menu : nombre d'articles restant à acheter
router.get('/shopping/count', wrap(() => ({ count: db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE checked = 0').get().n })));
router.post('/shopping/preview', wrap((req) => computeShopping(date(req.body.from), date(req.body.to))));
router.post('/shopping/bulk', wrap((req) => {
  const items = Array.isArray(req.body.items) ? req.body.items.slice(0, 200) : bad('Liste requise');
  const menu = req.body.source === 'menu';
  const list = listOf(req.body.list_id);
  addShopping(items, req.user.email, menu ? 'menu' : 'manuel', list.id);
  if (menu && req.body.from) setSetting('meal_last_generated', { from: req.body.from, to: req.body.to, list_id: list.id, at: new Date().toISOString() });
  broadcast('shopping', req.user.email);
  if (menu) notifier.fire('shoppingFromMenus', req.user.email, items.length, list.id);
  else if (items.length) notifier.fire('shopping', req.user.email, 'add', items.map((i) => String(i.name || '').trim()).filter(Boolean), list.id);
  return { ok: true };
}));
router.post('/shopping', wrap((req) => {
  const b = req.body || {};
  const list = listOf(b.list_id);
  const [item] = addShopping([b], req.user.email, 'manuel', list.id);
  broadcast('shopping', req.user.email);
  notifier.fire('shopping', req.user.email, 'add', [item.name], list.id);
  return { ok: true, item };
}));
router.put('/shopping/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(Number(req.params.id)) || bad('Article introuvable');
  const b = { ...cur, ...req.body };
  const name = str(b.name, 80) || cur.name;
  const shelf = str(b.shelf, 40) || cur.shelf;
  const list = listOf(b.list_id);
  let store = storeOf(b.store_id);
  if ('store_id' in req.body) remember(name, store); // choisi à la main
  else if (list.by_store && (shelf !== cur.shelf || list.id !== cur.list_id) && (store == null || !memoryOf(name))) store = guessStore(name, shelf);
  db.prepare(`UPDATE shopping_items SET name=?, qty=?, unit=?, note=?, shelf=?, list_id=?, store_id=?, checked=?,
    checked_at = CASE WHEN ? THEN COALESCE(checked_at, datetime('now')) ELSE NULL END WHERE id=?`)
    .run(name, num(b.qty), str(b.unit, 16), str(b.note, 120), shelf, list.id, store,
      b.checked ? 1 : 0, b.checked ? 1 : 0, cur.id);
  broadcast('shopping', req.user.email);
  if (!!b.checked !== !!cur.checked) notifier.fire('shopping', req.user.email, b.checked ? 'check' : 'uncheck', [cur.name], list.id);
  return itemOut(db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(cur.id));
}));
router.delete('/shopping/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM shopping_items WHERE id = ?').get(Number(req.params.id));
  db.prepare('DELETE FROM shopping_items WHERE id = ?').run(Number(req.params.id));
  broadcast('shopping', req.user.email);
  if (cur && !cur.checked) notifier.fire('shopping', req.user.email, 'remove', [cur.name], cur.list_id);
  return { ok: true };
}));

// plusieurs listes nommées
router.post('/shopping/lists', wrap((req) => {
  const name = str(req.body.name, 40) || bad('Donne un nom à la liste');
  const r = db.prepare('INSERT INTO shopping_lists (name, emoji, by_store) VALUES (?,?,?)')
    .run(name, str(req.body.emoji, 16) || '🛒', req.body.by_store === false ? 0 : 1);
  broadcast('shopping', req.user.email);
  return listById(r.lastInsertRowid);
}));
router.put('/shopping/lists/:id', wrap((req) => {
  const cur = listOf(req.params.id);
  const byStore = 'by_store' in req.body ? !!req.body.by_store : cur.by_store;
  db.transaction(() => {
    db.prepare('UPDATE shopping_lists SET name = ?, emoji = ?, by_store = ? WHERE id = ?')
      .run('name' in req.body ? str(req.body.name, 40) || bad('Donne un nom à la liste') : cur.name, str(req.body.emoji, 16) || cur.emoji, byStore ? 1 : 0, cur.id);
    if (byStore && !cur.by_store) assignStores();
  })();
  broadcast('shopping', req.user.email);
  return listById(cur.id);
}));
router.delete('/shopping/lists/:id', wrap((req) => {
  const cur = listOf(req.params.id);
  if (shoppingLists().length < 2) bad('Il faut garder au moins une liste');
  db.prepare('DELETE FROM shopping_lists WHERE id = ?').run(cur.id); // ses articles partent avec elle
  broadcast('shopping', req.user.email);
  return { ok: true };
}));

// magasins et rayons qu'on y achète
function saveStore(id, b, cur = {}) {
  const f = {
    name: str('name' in b ? b.name : cur.name, 40) || bad('Donne un nom au magasin'),
    emoji: str(b.emoji, 16) || cur.emoji || '🏬',
    color: /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : cur.color || '#3b82f6',
    shelves: Array.isArray(b.shelves) ? SHELVES.map((s) => s[0]).filter((s) => b.shelves.includes(s)) : cur.shelves || [],
  };
  if (stores().some((s) => s.id !== id && normKey(s.name) === normKey(f.name))) bad('Ce magasin existe déjà');
  return db.transaction(() => {
    const up = db.prepare('UPDATE stores SET name = ?, emoji = ?, color = ?, shelves = ? WHERE id = ?');
    // un rayon n'est rattaché qu'à un magasin : il quitte les autres
    for (const s of stores()) if (s.id !== id) up.run(s.name, s.emoji, s.color, JSON.stringify(s.shelves.filter((x) => !f.shelves.includes(x))), s.id);
    const vals = [f.name, f.emoji, f.color, JSON.stringify(f.shelves)];
    const sid = id ?? Number(db.prepare('INSERT INTO stores (name, emoji, color, shelves) VALUES (?,?,?,?)').run(...vals).lastInsertRowid);
    if (id) up.run(...vals, id);
    assignStores();
    return stores().find((s) => s.id === sid);
  })();
}
router.post('/stores', wrap((req) => {
  const s = saveStore(null, req.body || {});
  broadcast('shopping', req.user.email);
  return s;
}));
router.put('/stores/:id', wrap((req) => {
  const cur = stores().find((s) => s.id === Number(req.params.id)) || bad('Ce magasin n\'existe plus');
  const s = saveStore(cur.id, req.body || {}, cur);
  broadcast('shopping', req.user.email);
  return s;
}));
router.delete('/stores/:id', wrap((req) => {
  db.transaction(() => {
    db.prepare('DELETE FROM stores WHERE id = ?').run(Number(req.params.id));
    assignStores();
  })();
  broadcast('shopping', req.user.email);
  return { ok: true };
}));
// fin des courses : retire les articles cochés, éventuellement rangés au placard.
// list_id limite à une liste ; store_id à un magasin (avec les articles « n'importe où », affichés au même endroit)
router.post('/shopping/done', wrap((req) => {
  const list = req.body.list_id == null ? null : listOf(req.body.list_id);
  const store = list && list.by_store ? storeOf(req.body.store_id) : null;
  const checked = db.prepare(`SELECT * FROM shopping_items WHERE checked = 1 AND (@list IS NULL OR list_id = @list)
    AND (@store IS NULL OR store_id IS NULL OR store_id = @store)`).all({ list: list && list.id, store });
  if (req.body.toPantry) {
    const loc = (it) => (it.shelf === 'Surgelés' ? 'congelo' : ['Boucherie & volaille', 'Poissonnerie', 'Frais & charcuterie', 'Crèmerie & œufs'].includes(it.shelf) ? 'frigo' : 'placard');
    db.transaction(() => {
      for (const it of checked) {
        const same = db.prepare(`SELECT * FROM pantry WHERE ((food_id IS NOT NULL AND food_id = ?) OR name = ? COLLATE NOCASE) AND IFNULL(unit,'') = IFNULL(?,'') LIMIT 1`)
          .get(it.food_id, it.name, it.unit);
        if (same) db.prepare("UPDATE pantry SET qty = ?, updated_at = datetime('now') WHERE id = ?").run(same.qty == null || it.qty == null ? null : same.qty + it.qty, same.id);
        else db.prepare('INSERT INTO pantry (name, emoji, food_id, qty, unit, location) VALUES (?,?,?,?,?,?)').run(it.name, it.emoji, it.food_id, it.qty, it.unit, loc(it));
      }
    })();
    broadcast('pantry', req.user.email);
  }
  const del = db.prepare('DELETE FROM shopping_items WHERE id = ?');
  db.transaction(() => { for (const it of checked) del.run(it.id); })();
  broadcast('shopping', req.user.email);
  notifier.fire('shoppingDone', req.user.email, checked.length, list && list.id, store);
  return { removed: checked.length };
}));

// --- placard (inventaire)
function pantryFields(b, cur = {}) {
  const m = { ...cur, ...b };
  const food = m.food_id ? foodById(Number(m.food_id)) : db.prepare('SELECT * FROM foods WHERE name = ? COLLATE NOCASE AND archived = 0').get(String(m.name || '').trim());
  return {
    name: (food && food.name) || str(m.name, 80) || bad('Nom requis'),
    emoji: str(m.emoji, 16) || (food && food.emoji) || null,
    food_id: food ? food.id : null,
    qty: num(m.qty),
    unit: str(m.unit, 16) ?? (m.qty != null && food ? food.unit : null),
    location: ['frigo', 'congelo', 'placard'].includes(m.location) ? m.location : 'placard',
    expires_on: date(m.expires_on, false),
  };
}
router.post('/pantry', wrap((req) => {
  const f = pantryFields(req.body || {});
  const same = db.prepare('SELECT * FROM pantry WHERE IFNULL(food_id, -1) = IFNULL(@food_id, -1) AND name = @name COLLATE NOCASE AND location = @location AND IFNULL(unit,\'\') = IFNULL(@unit,\'\') LIMIT 1').get(f);
  if (same && !f.expires_on) {
    db.prepare("UPDATE pantry SET qty = ?, updated_at = datetime('now') WHERE id = ?").run(same.qty == null || f.qty == null ? (f.qty ?? same.qty) : same.qty + f.qty, same.id);
  } else {
    db.prepare('INSERT INTO pantry (name, emoji, food_id, qty, unit, location, expires_on) VALUES (@name,@emoji,@food_id,@qty,@unit,@location,@expires_on)').run(f);
  }
  broadcast('pantry', req.user.email);
  return { ok: true };
}));
router.put('/pantry/:id', wrap((req) => {
  const cur = db.prepare('SELECT * FROM pantry WHERE id = ?').get(Number(req.params.id)) || bad('Article introuvable');
  const f = { ...pantryFields(req.body || {}, cur), id: cur.id };
  if (f.qty != null && f.qty <= 0) db.prepare('DELETE FROM pantry WHERE id = ?').run(cur.id);
  else db.prepare("UPDATE pantry SET name=@name, emoji=@emoji, food_id=@food_id, qty=@qty, unit=@unit, location=@location, expires_on=@expires_on, updated_at=datetime('now') WHERE id=@id").run(f);
  broadcast('pantry', req.user.email);
  return { ok: true };
}));
router.delete('/pantry/:id', wrap((req) => {
  db.prepare('DELETE FROM pantry WHERE id = ?').run(Number(req.params.id));
  broadcast('pantry', req.user.email);
  return { ok: true };
}));

// ---------------------------------------------------------------- intégrations
function planOn(day, slot) { return db.prepare('SELECT * FROM meal_plan WHERE date = ? AND slot = ?').get(day, slot); }

/** Repas pour le planning / la page Aujourd'hui (si activé dans les réglages). */
function agendaItems(fromKey, toKey) {
  const s = mealSettings();
  if (!s.enabled || !s.in_planning) return [];
  return db.prepare('SELECT * FROM meal_plan WHERE date BETWEEN ? AND ?').all(fromKey, toKey).map((p) => {
    const d = describe(p);
    return { date: p.date, item: { key: `m${p.date}${p.slot}`, kind: 'meal', id: `${p.date}|${p.slot}`, title: d.title, icon: d.emoji,
      color: '#e8a33d', member_ids: [], start: s.times[p.slot], end: null, all_day: false, slot: p.slot } };
  });
}

/** Bandeau de l'écran de la maison : « Ce midi » / « Ce soir » / « Demain midi ». */
function displayMeals(now = new Date(), force = false) {
  const s = mealSettings();
  if (!s.enabled || (!s.on_display && !force)) return null;
  const today = now.toLocaleDateString('sv-SE');
  const tomorrow = new Date(now.getTime() + 864e5).toLocaleDateString('sv-SE');
  const hm = now.toTimeString().slice(0, 5);
  const out = [];
  const push = (label, day, slot) => { const p = planOn(day, slot); if (p) out.push({ label, slot, ...describe(p) }); };
  if (hm < '14:00') push('Ce midi', today, 'midi');
  if (hm < '21:00') push('Ce soir', today, 'soir');
  if (hm >= '19:00') push('Demain midi', tomorrow, 'midi');
  return out;
}

/** Une ligne pour le récap du matin. */
function digestLine(now = new Date()) {
  const s = mealSettings();
  if (!s.enabled || s.in_planning) return null; // déjà dans le programme sinon
  const today = now.toLocaleDateString('sv-SE');
  const parts = SLOTS.map((slot) => { const p = planOn(today, slot); return p ? `${slot === 'midi' ? 'Midi' : 'Soir'} : ${describe(p).emoji} ${describe(p).title}` : null; }).filter(Boolean);
  return parts.length ? `🍽️ ${parts.join(' · ')}` : null;
}

module.exports = { router, seed, setBroadcast, mealSettings, computeShopping, addShopping, guessStore, setupShopping, roundQty, describe, agendaItems, displayMeals, digestLine, BadRequest };
