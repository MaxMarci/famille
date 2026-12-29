// 🍽️ Repas & menus — idées de repas, menus de la semaine, modèles, liste de courses, placard
import { state, el, esc, modal, confirmBox, toast, todayKey, addDays, mondayOf, fromKey, fmtDay, EMOJIS, undoToast, emojiField, showActiveChip } from '../core.js';

// ------------------------------------------------------------------ état (survit aux changements d'onglet)
const M = {
  data: readLS('repas_cache', null),
  weekStart: null,
  filters: { prot: [], time: 0, easy: false, healthy: false, season: true, fav: false, pantry: false, tag: '', ...readLS('repas_filters', {}) },
  q: '',
  ideas: null,          // suggestions affichées dans « Idées »
  rk: new Map(),        // ordre aléatoire stable par session (rotation)
  showChecked: false,
  list: readLS('courses_liste', null),   // liste affichée, gardée sur ce téléphone
  store: null,                           // magasin affiché (null = tout)
};
// le magasin choisi survit à une fermeture de l'appli pendant les courses, pas jusqu'à la semaine suivante
{ const s = readLS('courses_magasin', null); if (s && Date.now() - s.at < 3 * 3600e3) M.store = s.id; }
function readLS(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
const saveFilters = () => localStorage.setItem('repas_filters', JSON.stringify(M.filters));
const saveCache = () => { try { localStorage.setItem('repas_cache', JSON.stringify(M.data)); } catch { /* quota */ } };

const SLOT_L = { midi: 'Midi', soir: 'Soir' };
const SLOTS = ['midi', 'soir'];
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const LOCS = { frigo: ['🧊', 'Frigo'], congelo: ['❄️', 'Congélateur'], placard: ['🗄️', 'Placard'] };
const PROT = [['viande', '🥩', 'Viande'], ['volaille', '🍗', 'Volaille'], ['poisson', '🐟', 'Poisson'], ['oeuf', '🥚', 'Œufs'],
  ['legumineuse', '🫘', 'Légumineuses'], ['vege', '🌱', 'Végé'], ['sans', '🚫', 'Sans protéine']];
const CATS = { proteine: 'Protéine', legumineuse: 'Légumineuse', feculent: 'Féculent', legume: 'Légume', fruit: 'Fruit', cremerie: 'Crèmerie', epicerie: 'Épicerie' };
const AROMATICS = new Set(['Oignon', 'Ail']);
const PLURAL = new Set(['tranche', 'baguette', 'boîte', 'botte', 'cube', 'gousse', 'pincée']);

// ------------------------------------------------------------------ utilitaires
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const month = () => new Date().getMonth() + 1;
const monthOf = (k) => fromKey(k).getMonth() + 1;
const food = (id) => M.data.foods.find((f) => f.id === Number(id));
const dish = (id) => M.data.dishes.find((d) => d.id === Number(id));
const foods = () => M.data.foods.filter((f) => !f.archived);
const dishes = () => M.data.dishes.filter((d) => !d.archived);
const inSeason = (f, m = month()) => !f || !f.months || f.months.includes(m);
const colls = () => M.data.collections || [];
const coll = (k) => colls().find((c) => c.key === k);
/** Texte cherchable d'un plat : nom, ingrédients, collections */
const dishText = (d, e = d) => [d.name, ...[e.protein_id, e.starch_id, ...(e.veg_ids || []), ...(d.extras || []).map((x) => x[0])].map((id) => food(id)?.name),
  ...(d.tags || []).map((t) => coll(t)?.n)].filter(Boolean).join(' ');
/** Jours « riches en fer » (Santé → Cycle) */
const ironDay = (k) => !!M.data.iron?.dates?.includes(k);
function ironBanner(from, to) {
  const ds = (M.data.iron?.dates || []).filter((k) => k >= from && k <= to);
  if (!ds.length) return '';
  const names = (M.data.iron.who || []).map((w) => w.name).filter(Boolean);
  const range = ds.length === 1 ? fmtDay(ds[0], { weekday: 'long' }) : `${fmtDay(ds[0], { weekday: 'short', day: 'numeric' })} → ${fmtDay(ds.at(-1), { weekday: 'short', day: 'numeric' })}`;
  return `<div class="iron-banner"><span>💪</span><div style="flex:1;min-width:0"><b>Plats riches en fer mis en avant</b>
    <div class="small muted">${names.length ? `Règles de ${esc(names.join(' et '))} · ` : ''}${esc(range)}</div></div>
    <button class="btn small" data-act="ftag-fer">Voir les idées</button></div>`;
}
const lists = () => M.data.lists || [];
const stores = () => M.data.stores || [];
const storeById = (id) => stores().find((s) => s.id === id);
const curList = () => lists().find((l) => l.id === M.list) || lists()[0] || { name: 'Courses', emoji: '🛒', by_store: false };
const listItems = (l = curList()) => M.data.shopping.filter((x) => x.list_id === l.id);
const hasStores = (l) => !!l?.by_store && stores().length > 0;
const curStore = () => (hasStores(curList()) ? storeById(M.store) : null) || null;
/** Articles à l'écran : ceux du magasin choisi et ceux qu'on trouve n'importe où. */
const visibleItems = () => { const s = curStore(); return listItems().filter((x) => !s || x.store_id == null || x.store_id === s.id); };
function showList(id) { M.list = id; localStorage.setItem('courses_liste', JSON.stringify(id)); }
function showStore(id) { M.store = id; localStorage.setItem('courses_magasin', JSON.stringify({ id, at: Date.now() })); }
const STORE_COLORS = ['#3b82f6', '#16a34a', '#e11d48', '#f59e0b', '#8b5cf6', '#0d9488', '#ec4899', '#64748b'];
const pantryHas = (fid) => M.data.pantry.some((p) => p.food_id === fid);
const planOf = (k, slot) => M.data.plan.find((p) => p.date === k && p.slot === slot);
const fmtNum = (v) => String(Math.round(v * 100) / 100).replace('.', ',');
export function fmtQty(q, unit) {
  if (q == null || q === '') return '';
  if (unit === 'g' && q >= 1000) return `${fmtNum(q / 1000)} kg`;
  if (unit === 'ml' && q >= 1000) return `${fmtNum(q / 1000)} L`;
  if (!unit || unit === 'pièce') return `× ${fmtNum(q)}`;
  return `${fmtNum(q)} ${unit}${PLURAL.has(unit) && q > 1 ? 's' : ''}`;
}
/** [9,10,11,12,1,2,3,4] ou [1,2,3,4,9,10,11,12] → « sept.–avr. » */
function seasonLabel(ms) {
  const set = new Set(ms);
  const start = ms.find((x) => !set.has(x === 1 ? 12 : x - 1)) ?? ms[0];
  let end = start; while (set.has((end % 12) + 1) && (end % 12) + 1 !== start) end = (end % 12) + 1;
  const ab = (x) => (MONTHS[x - 1].length > 4 ? `${MONTHS[x - 1].slice(0, 4)}.` : MONTHS[x - 1]);
  return start === end ? ab(start) : `${ab(start)}–${ab(end)}`;
}
const stepOf = (q, unit) => (unit === 'g' || unit === 'ml' ? (q >= 200 ? 50 : 10) : unit === 'baguette' ? 0.5 : 1);
const rk = (id) => { if (!M.rk.has(id)) M.rk.set(id, Math.random()); return M.rk.get(id); };
const firstName = (email) => { const n = (email || '').split('@')[0].split('.')[0]; return n ? n[0].toUpperCase() + n.slice(1) : ''; };

async function call(method, url, body) {
  const r = await fetch(`/api/meals${url}`, {
    method, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new Error('Hors ligne'); });
  if (r.status === 401) { location.href = '/login'; throw new Error('Session expirée'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Erreur ${r.status}`);
  return j;
}
let rerender = () => {};
async function loadState() {
  M.data = await call('GET', '/state');
  saveCache();
  rerender();
  document.dispatchEvent(new Event('shopping-changed')); // pastille du menu
}

/** Appui court / appui long sur les éléments [data-press] d'un conteneur. */
function bindPress(root, handler) {
  let timer = null; let target = null; let fired = false; let sx = 0; let sy = 0;
  const cancel = () => { clearTimeout(timer); timer = null; target = null; };
  root.addEventListener('pointerdown', (e) => {
    const t = e.target.closest('[data-press]');
    if (!t || !root.contains(t) || e.button > 0) return;
    target = t; fired = false; sx = e.clientX; sy = e.clientY;
    t.classList.add('pressing');
    timer = setTimeout(() => {
      fired = true; t.classList.remove('pressing');
      if (navigator.vibrate) navigator.vibrate(15);
      handler(t, true);
    }, 450);
  });
  root.addEventListener('pointermove', (e) => { if (target && Math.hypot(e.clientX - sx, e.clientY - sy) > 10) { target.classList.remove('pressing'); cancel(); } });
  root.addEventListener('pointerup', () => {
    if (!target) return;
    const t = target; t.classList.remove('pressing'); cancel();
    if (!fired) handler(t, false);
  });
  ['pointercancel', 'pointerleave'].forEach((ev) => root.addEventListener(ev, (e) => { if (target && (ev === 'pointercancel' || e.target === target)) { target.classList.remove('pressing'); cancel(); } }));
  root.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-press]')) e.preventDefault(); });
  // clavier
  root.addEventListener('keydown', (e) => { const t = e.target.closest('[data-press]'); if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); handler(t, e.shiftKey); } });
}

// ------------------------------------------------------------------ moteur de suggestions
function protClass(f) {
  if (!f) return 'sans';
  if (f.cat === 'legumineuse') return 'legumineuse';
  return f.sub || 'vege';
}
function protOk(f, F = M.filters) {
  if (!F.prot.length) return true;
  const c = protClass(f);
  if (F.prot.includes(c)) return true;
  return F.prot.includes('vege') && ['oeuf', 'vege', 'legumineuse', 'sans'].includes(c);
}
/** Aliments possibles pour un emplacement : p (protéine), f (féculent), l (légume). */
function slotFoods(slot, { m = month(), F = M.filters, season = F.season } = {}) {
  let list = foods().filter((f) => (slot === 'p' ? ['proteine', 'legumineuse'].includes(f.cat) && protOk(f, F)
    : slot === 'f' ? ['feculent', 'legumineuse'].includes(f.cat)
      : f.cat === 'legume' && !AROMATICS.has(f.name)));
  if (season) list = list.filter((f) => inSeason(f, m));
  return list;
}
/** Ordre de rotation : favoris et placard d'abord, puis le reste, mélangé une fois par session. */
function rotationOrder(list) {
  const w = (f) => (f.favorite ? 0 : 1) + (pantryHas(f.id) ? 0 : 0.5);
  return list.slice().sort((a, b) => w(a) - w(b) || rk(a.id) - rk(b.id));
}
function nextFood(slot, currentId, exclude = [], ctx = {}) {
  const list = rotationOrder(slotFoods(slot, ctx)).filter((f) => f.id === currentId || !exclude.includes(f.id));
  if (!list.length) return currentId;
  const i = list.findIndex((f) => f.id === currentId);
  return list[(i + 1) % list.length].id;
}
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
/** Puces « collection » pour les listes (filtre à choix unique) */
const tagChips = () => colls().map((c) => `<button type="button" class="chip" data-tag="${c.key}">${c.e} ${esc(c.n)}</button>`).join('');
function toggleTagChip(root, btn, cur) {
  const v = cur === btn.dataset.tag ? '' : btn.dataset.tag;
  root.querySelectorAll('[data-tag]').forEach((x) => x.classList.toggle('on', x.dataset.tag === v));
  return v;
}

/** Transforme un plat en repas conforme aux filtres (ou null si incompatible). */
function resolveDish(d, { k = todayKey(), F = M.filters, strict = true } = {}) {
  const m = monthOf(k);
  if (strict) {
    if (F.time && d.minutes > F.time) return null;
    if (F.easy && d.effort > 1) return null;
    if (F.healthy && !d.healthy) return null;
    if (F.fav && !d.favorite) return null;
    if (F.tag && !(d.tags || []).includes(F.tag)) return null;
    if (F.season && d.months && !d.months.includes(m)) return null;
  }
  const e = { kind: 'dish', dish_id: d.id, protein_id: d.protein_id, starch_id: d.starch_id, veg_ids: [...d.veg_ids] };
  // protéine
  if (strict && F.prot.length) {
    const p = food(e.protein_id);
    if (!protOk(p, F)) {
      if (!d.flex) return null;
      const alt = slotFoods('p', { m, F, season: false }).filter((f) => protClass(f) !== 'sans');
      if (F.prot.length === 1 && F.prot[0] === 'sans') e.protein_id = null;
      else if (alt.length) e.protein_id = pick(alt).id; else return null;
    }
  }
  // légumes de saison : on remplace ceux qui ne le sont pas
  // (un plat « signature » dont aucun légume n'est de saison — shakshuka en hiver — n'est pas proposé)
  if (F.season && strict && d.name && !d.flex && e.veg_ids.length && e.veg_ids.every((v) => !inSeason(food(v), m))) return null;
  if (F.season) {
    e.veg_ids = e.veg_ids.map((v) => {
      const f = food(v);
      if (!f || inSeason(f, m)) return v;
      const alt = slotFoods('l', { m, F }).filter((x) => !e.veg_ids.includes(x.id));
      return alt.length ? pick(alt).id : v;
    });
  }
  const hits = [e.protein_id, e.starch_id, ...e.veg_ids].filter((id) => id && pantryHas(id));
  if (strict && F.pantry && !hits.length) return null;
  return e;
}
function recentPenalty(dishId, k) {
  let p = 0;
  for (const x of M.data.plan) {
    if (x.dish_id !== dishId) continue;
    const dd = Math.abs(fromKey(x.date) - fromKey(k)) / 864e5;
    if (dd < 0.5) continue;
    if (dd <= 7) p += 2.5; else if (dd <= 14) p += 1;
  }
  return p;
}
/** Suggestions : plats compatibles, triés par un score (favoris, placard, saison, variété) + hasard. */
function suggest(n = 6, { k = todayKey(), exclude = [], F = M.filters, q = '' } = {}) {
  const qn = norm(q);
  const neighbours = [addDays(k, -1), addDays(k, 1)].flatMap((d) => SLOTS.map((s) => planOf(d, s))).filter(Boolean);
  const out = [];
  for (const d of dishes()) {
    if (exclude.includes(d.id)) continue;
    const e = resolveDish(d, { k, F });
    if (!e) continue;
    if (qn && !norm(`${entryTitle(e)} ${dishText(d, e)}`).includes(qn)) continue;
    const comps = [e.protein_id, e.starch_id, ...e.veg_ids].map(food).filter(Boolean);
    let score = Math.random() * 1.6;
    if (d.favorite) score += 1.3;
    score += comps.filter((f) => f.favorite).length * 0.3;
    score += comps.filter((f) => pantryHas(f.id)).length * 0.7;
    score -= recentPenalty(d.id, k);
    if (ironDay(k) && (d.tags || []).includes('fer')) score += 1.6; // règles : viande rouge, lentilles, boudin…
    const p = food(e.protein_id);
    if (p && neighbours.some((x) => x.protein_id && protClass(food(x.protein_id)) === protClass(p))) score -= 0.8;
    out.push({ e, d, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out.slice(0, n).map((x) => x.e);
}

// ------------------------------------------------------------------ rendu d'un repas
export function entryTitle(e) {
  if (!e) return '';
  if (e.kind === 'special') { const s = M.data.specials.find((x) => x.key === e.special); return e.title || s?.n || 'Repas'; }
  if (e.kind === 'text') return e.title || 'Repas';
  const d = dish(e.dish_id);
  if (e.title) return e.title;
  if (d?.name) return d.name;
  const names = [e.protein_id, e.starch_id, ...(e.veg_ids || [])].map(food).filter(Boolean).map((f, i) => (i ? f.name.toLowerCase() : f.name));
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} & ${names.at(-1)}` : names[0] || 'Repas';
}
function entryEmoji(e) {
  if (!e) return '🍽️';
  if (e.emoji) return e.emoji;
  if (e.kind === 'special') return M.data.specials.find((x) => x.key === e.special)?.e || '🍴';
  if (e.kind === 'text') return '🍽️';
  const d = dish(e.dish_id);
  return d?.name ? d.emoji : (food(e.protein_id) || food(e.starch_id))?.emoji || '🍽️';
}
/** Puces de composition : appui court = au suivant, appui long = choisir dans la liste. */
function chipsHTML(e, { interactive = true, k } = {}) {
  if (!e || e.kind !== 'dish') return '';
  const m = k ? monthOf(k) : month();
  const chip = (slot, id, i = 0) => {
    const f = food(id);
    const lbl = { p: 'Protéine', f: 'Féculent', l: 'Légume' }[slot];
    if (!f) return interactive ? `<button type="button" class="comp empty" data-press data-slot="${slot}" data-i="${i}">＋ ${lbl.toLowerCase()}</button>` : '';
    const flags = `${!inSeason(f, m) ? '<i title="Hors saison">⏳</i>' : ''}${pantryHas(f.id) ? '<i title="Déjà à la maison">🏠</i>' : ''}${f.favorite ? '<i>⭐</i>' : ''}`;
    return `<${interactive ? 'button type="button"' : 'span'} class="comp c-${slot}" ${interactive ? `data-press data-slot="${slot}" data-i="${i}" title="${lbl} : appui court = changer, appui long = choisir"` : ''}>
      <span class="ce">${esc(f.emoji)}</span>${esc(f.name)}${flags}</${interactive ? 'button' : 'span'}>`;
  };
  const d = dish(e.dish_id);
  let h = chip('p', e.protein_id) + chip('f', e.starch_id);
  (e.veg_ids || []).forEach((v, i) => { h += chip('l', v, i); });
  if (interactive && (e.veg_ids || []).length < 4) h += `<button type="button" class="comp add" data-press data-slot="l" data-i="${(e.veg_ids || []).length}">＋ 🥕</button>`;
  if (!interactive && d?.name && !h.trim()) return '';
  return `<div class="comps">${h}</div>`;
}
function metaHTML(e) {
  const d = e && dish(e.dish_id);
  if (!d) return '';
  const hits = [e.protein_id, e.starch_id, ...(e.veg_ids || [])].map(food).filter((f) => f && pantryHas(f.id));
  return `<div class="meal-meta">
    <span>⏱ ${d.minutes < 60 ? `${d.minutes} min` : `${Math.floor(d.minutes / 60)} h${d.minutes % 60 ? String(d.minutes % 60).padStart(2, '0') : ''}`}</span>
    ${d.effort === 1 ? '<span>👌 Pas prise de tête</span>' : d.effort === 3 ? '<span>👨‍🍳 Petit défi</span>' : ''}
    ${d.healthy ? '<span>🥗 Healthy</span>' : ''}
    ${(d.tags || []).map(coll).filter(Boolean).slice(0, 2).map((c) => `<span>${c.e} ${esc(c.n)}</span>`).join('')}
    ${hits.length ? `<span class="ok">🏠 Déjà là : ${hits.map((f) => esc(f.name.toLowerCase())).join(', ')}</span>` : ''}</div>`;
}
let pickFoodRef = async () => undefined; // fourni par la vue (fiche de choix d'un aliment)
/** Modifie un repas suite à un appui sur une puce. Retourne true si modifié. */
async function pressChip(e, t, long, k) {
  const slot = t.dataset.slot; const i = Number(t.dataset.i || 0);
  const ctx = { m: k ? monthOf(k) : month() };
  const cur = slot === 'p' ? e.protein_id : slot === 'f' ? e.starch_id : e.veg_ids[i];
  let next;
  if (long || cur == null) {
    next = await pickFoodRef(slot, cur, ctx);
    if (next === undefined) return false;
  } else {
    next = nextFood(slot, cur, slot === 'l' ? e.veg_ids : [], ctx);
  }
  if (slot === 'p') e.protein_id = next;
  else if (slot === 'f') e.starch_id = next;
  else if (next == null) e.veg_ids.splice(i, 1);
  else e.veg_ids[i] = next;
  return true;
}

// ------------------------------------------------------------------ vue
export default async function meals(view) {
  const params = () => new URLSearchParams(location.hash.split('?')[1] || '');
  const tab = () => params().get('t') || 'semaine';
  if (params().get('d')) M.weekStart = mondayOf(params().get('d'));
  M.weekStart = M.weekStart || mondayOf(todayKey());
  if (params().get('l')) { // ouverte depuis une notification : tout de la liste concernée
    showList(Number(params().get('l'))); showStore(null);
    history.replaceState(history.state, '', '#/repas?t=courses');
  }
  rerender = () => { if (!document.querySelector('.modal-back')) draw(); };
  pickFoodRef = pickFood;

  if (!M.data) view.innerHTML = '<div class="empty"><span class="big">🍽️</span>Chargement…</div>';
  else draw();
  try { await loadState(); } catch (e) { if (!M.data) throw e; toast('Hors ligne : dernières données connues', true); }

  function draw() {
    if (!M.data) return;
    const t = tab();
    const scroll = window.scrollY;
    const typed = keepTyping();
    const nShop = M.data.shopping.filter((s) => !s.checked).length;
    const tabs = [['semaine', '📅', 'Semaine'], ['idees', '💡', 'Idées'], ['courses', '🛒', `Courses${nShop ? ` <b class="cnt">${nShop}</b>` : ''}`], ['placard', '🏠', 'Placard'], ['reglages', '⚙️', '']];
    view.innerHTML = `<div class="meals">
      ${t === 'courses' ? listBarHTML() : `<div class="page-head"><div><h1>🍽️ Repas</h1><div class="muted small">${t === 'placard' ? 'Ce qu\'on a déjà à la maison' : 'On ne sait jamais quoi cuisiner… plus maintenant !'}</div></div></div>`}
      <nav class="m-tabs">${tabs.map(([k, i, l]) => `<a href="#/repas?t=${k}" class="${t === k ? 'on' : ''}" ${l ? '' : 'aria-label="Réglages"'}><span>${i}</span>${l ? `<span class="tl">${l}</span>` : ''}</a>`).join('')}</nav>
      <div class="m-body">${t === 'idees' ? viewIdeas() : t === 'courses' ? viewShopping() : t === 'placard' ? viewPantry() : t === 'reglages' ? viewSettings() : viewWeek()}</div></div>`;
    const same = draw.last === location.hash;
    window.scrollTo(0, same ? scroll : 0);
    // semaine en cours sur téléphone : on se place directement sur aujourd'hui
    if (!same && t === 'semaine') {
      const td = view.querySelector('.m-day.today');
      if (td && td.getBoundingClientRect().top > window.innerHeight * 0.45) window.scrollTo(0, td.getBoundingClientRect().top + window.scrollY - 70);
    }
    draw.last = location.hash;
    if (t === 'courses' || t === 'placard') view.querySelector('.add-bar input')?.setAttribute('autocomplete', 'off');
    if (same) typed?.();
    showActiveChip(view);
  }
  /** Une mise à jour de l'autre parent ne doit pas effacer l'article en cours de saisie. */
  function keepTyping() {
    const f = view.querySelector('.add-bar'); if (!f) return null;
    const { n, q } = f.elements; const vals = [n.value, q.value]; const focused = [n, q].find((x) => x === document.activeElement)?.name;
    if (!vals.some(Boolean) && !focused) return null;
    return () => {
      const g = view.querySelector('.add-bar'); if (!g) return;
      [g.elements.n.value, g.elements.q.value] = vals;
      if (focused) g.elements[focused].focus({ preventScroll: true });
    };
  }

  // ================================================================ SEMAINE
  function viewWeek() {
    const tk = todayKey();
    const ws = M.weekStart;
    const rel = ws === mondayOf(tk) ? 'Cette semaine' : ws === addDays(mondayOf(tk), 7) ? 'Semaine prochaine' : ws < mondayOf(tk) ? 'Semaine passée' : '';
    const st = M.data.settings;
    let h = `<div class="wk-nav"><button class="btn small" data-act="wk" data-n="-7" aria-label="Semaine précédente">◀</button>
      <div class="wk-title"><b>Semaine du ${esc(fmtDay(ws, { day: 'numeric', month: 'long' }))}</b>${rel ? `<span class="badge accent">${rel}</span>` : ''}</div>
      <button class="btn small" data-act="wk" data-n="7" aria-label="Semaine suivante">▶</button></div>
      <div class="m-actions">
        <button class="btn primary" data-act="fill">✨ Compléter la semaine</button>
        <button class="btn" data-act="templates">📋 Modèles</button>
        <button class="btn" data-act="gen">🛒 Liste de courses</button>
        <button class="btn ghost" data-act="clear">🗑️ Vider</button></div>
      ${ironBanner(ws, addDays(ws, 6))}
      <div class="wk-grid">`;
    for (let i = 0; i < 7; i++) {
      const k = addDays(ws, i);
      const dow = fromKey(k).getDay();
      const past = k < tk;
      const shown = SLOTS.filter((s) => planOf(k, s) || (!past && st.slots[s].includes(dow)));
      const hidden = past ? [] : SLOTS.filter((s) => !shown.includes(s));
      h += `<section class="m-day ${k === tk ? 'today' : ''} ${k < tk ? 'past' : ''}">
        <header><b class="cap">${esc(fmtDay(k, { weekday: 'long' }))}</b> <span class="muted">${esc(fmtDay(k, { day: 'numeric', month: 'short' }))}</span>${k === tk ? ' <span class="badge today">aujourd\'hui</span>' : ''}${ironDay(k) ? ' <span class="iron-dot" title="Plats riches en fer mis en avant">💪</span>' : ''}</header>
        ${shown.map((s) => slotHTML(k, s)).join('') || '<div class="small muted" style="padding:0 6px 6px">—</div>'}
        ${hidden.length ? `<div class="add-slot">${hidden.map((s) => `<button class="link-btn" data-act="open" data-k="${k}" data-s="${s}">＋ ${SLOT_L[s].toLowerCase()}</button>`).join('')}</div>` : ''}
      </section>`;
    }
    return `${h}</div>
      <p class="small muted" style="text-align:center;margin-top:14px">🎲 Appui court : nouvelle idée · appui long : choisir · touchez un repas pour le modifier</p>`;
  }
  function slotHTML(k, s) {
    const e = planOf(k, s);
    const def = M.data.settings.servings;
    if (!e) {
      return `<div class="m-slot empty"><span class="sl">${SLOT_L[s]}</span>
        <button class="m-main" data-act="open" data-k="${k}" data-s="${s}"><span class="me">➕</span><span class="mt muted">Choisir un repas</span></button>
        <button class="dice" data-press="dice" data-k="${k}" data-s="${s}" aria-label="Suggestion">🎲</button></div>`;
    }
    const comps = e.kind === 'dish' ? [e.protein_id, e.starch_id, ...e.veg_ids].map(food).filter(Boolean) : [];
    return `<div class="m-slot ${e.kind !== 'dish' ? 'special' : ''}"><span class="sl">${SLOT_L[s]}</span>
      <button class="m-main" data-act="open" data-k="${k}" data-s="${s}"><span class="me">${esc(entryEmoji(e))}</span>
        <span class="mt"><b>${esc(entryTitle(e))}</b>
        <span class="ms">${dish(e.dish_id)?.name ? comps.map((f) => esc(f.emoji)).join('') : ''}${e.servings && e.servings !== def ? ` · 👥 ${e.servings}` : ''}${e.note ? ` · ${esc(e.note)}` : ''}</span></span></button>
      <button class="dice" data-press="dice" data-k="${k}" data-s="${s}" aria-label="Autre idée">🎲</button></div>`;
  }
  async function savePlan(k, s, e) {
    const row = await call('PUT', `/plan/${k}/${s}`, e);
    const i = M.data.plan.findIndex((p) => p.date === k && p.slot === s);
    if (i >= 0) M.data.plan[i] = row; else M.data.plan.push(row);
    saveCache();
  }
  async function deletePlan(k, s) {
    await call('DELETE', `/plan/${k}/${s}`);
    M.data.plan = M.data.plan.filter((p) => !(p.date === k && p.slot === s));
    saveCache();
  }
  const cleanEntry = (e) => ({ kind: e.kind, dish_id: e.dish_id ?? null, special: e.special ?? null, title: e.title ?? null, emoji: e.emoji ?? null,
    protein_id: e.protein_id ?? null, starch_id: e.starch_id ?? null, veg_ids: e.veg_ids || [], servings: e.servings ?? null, note: e.note ?? null });

  async function dice(k, s) {
    const prev = planOf(k, s);
    const [e] = suggest(1, { k, exclude: prev?.dish_id ? [prev.dish_id] : [] });
    if (!e) return toast('Aucune idée avec ces filtres (Idées → filtres)', true);
    if (prev?.servings) e.servings = prev.servings;
    await savePlan(k, s, e); draw();
    undoToast(`${entryEmoji(e)} ${entryTitle(e)}`, async () => {
      if (prev) await savePlan(k, s, cleanEntry(prev)); else await deletePlan(k, s);
      draw();
    });
  }

  async function fillWeek() {
    const st = M.data.settings;
    const entries = []; const used = [];
    const tk = todayKey();
    for (let i = 0; i < 7; i++) {
      const k = addDays(M.weekStart, i);
      if (k < tk) continue;
      const dow = fromKey(k).getDay();
      for (const s of SLOTS) {
        if (!st.slots[s].includes(dow) || planOf(k, s)) continue;
        const [e] = suggest(1, { k, exclude: used });
        if (!e) continue;
        used.push(e.dish_id);
        entries.push({ ...e, date: k, slot: s });
        M.data.plan.push({ ...e, date: k, slot: s }); // variété : pris en compte pour les suivants
      }
    }
    if (!entries.length) { await loadState(); return toast('Rien à compléter : la semaine est déjà prévue 👍'); }
    await call('POST', '/plan/bulk', { entries, mode: 'fill' });
    await loadState();
    undoToast(`✨ ${entries.length} repas proposés`, async () => {
      for (const e of entries) await call('DELETE', `/plan/${e.date}/${e.slot}`).catch(() => {});
      await loadState();
    });
  }

  // ================================================================ IDÉES
  function filterBar() {
    const F = M.filters;
    const on = (b) => (b ? 'on' : '');
    const n = F.prot.length + (F.time ? 1 : 0) + (F.tag ? 1 : 0) + [F.easy, F.healthy, F.fav, F.pantry].filter(Boolean).length;
    return `<div class="f-bar">
      <div class="f-row envie"><span class="f-lbl">Envie de…</span>${colls().map((c) => `<button class="chip ${on(F.tag === c.key)}" data-act="ftag" data-v="${c.key}">${c.e} ${esc(c.n)}</button>`).join('')}</div>
      <div class="f-row">${PROT.map(([k, e, l]) => `<button class="chip ${on(F.prot.includes(k))}" data-act="fp" data-v="${k}">${e} ${l}</button>`).join('')}</div>
      <div class="f-row">${[[15, '⚡ 15 min'], [30, '⏱ 30 min'], [45, '⏱ 45 min']].map(([v, l]) => `<button class="chip ${on(F.time === v)}" data-act="ft" data-v="${v}">${l}</button>`).join('')}
        <button class="chip ${on(F.easy)}" data-act="fb" data-v="easy">👌 Pas prise de tête</button>
        <button class="chip ${on(F.healthy)}" data-act="fb" data-v="healthy">🥗 Healthy</button>
        <button class="chip ${on(F.season)}" data-act="fb" data-v="season">🍂 De saison</button>
        <button class="chip ${on(F.fav)}" data-act="fb" data-v="fav">⭐ Favoris</button>
        <button class="chip ${on(F.pantry)}" data-act="fb" data-v="pantry">🏠 Avec ce que j'ai</button>
        ${n ? '<button class="chip" data-act="freset">✕ Effacer</button>' : ''}</div></div>`;
  }
  function viewIdeas() {
    const m = month();
    if (!M.ideas) M.ideas = suggest(8, { q: M.q });
    const seasonal = foods().filter((f) => (f.cat === 'legume' || f.cat === 'fruit') && f.months && f.months.includes(m));
    const nDish = dishes().length;
    let h = `<div class="search"><input type="search" class="q" placeholder="🔍 Un plat, un ingrédient (courgette, poulet…)" value="${esc(M.q)}"></div>
      ${M.filters.tag === 'fer' ? '' : ironBanner(todayKey(), addDays(todayKey(), 6))}
      ${filterBar()}
      <details class="season card"><summary>🍂 De saison en ${MONTHS[m - 1]} <span class="s-emo">${[...new Set(seasonal.map((f) => f.emoji))].slice(0, 14).join('')}</span></summary>
        <div class="s-list">${seasonal.map((f) => `<span>${esc(f.emoji)} ${esc(f.name)}</span>`).join('')}</div></details>
      <div class="row" style="margin:14px 0 10px"><h2>${M.q ? `Résultats pour « ${esc(M.q)} »` : coll(M.filters.tag) ? `${coll(M.filters.tag).e} ${esc(coll(M.filters.tag).n)}` : '💡 Idées pour vous'}</h2><span class="spacer"></span>
        <button class="btn small" data-act="shuffle">🔀 Autres idées</button></div>`;
    if (!M.ideas.length) h += '<div class="empty card"><span class="big">🤷</span>Aucune idée avec ces filtres. Essaie d\'en retirer un.</div>';
    h += `<div class="idea-grid">${M.ideas.map((e, i) => ideaCard(e, i)).join('')}</div>
      <div class="m-actions" style="justify-content:center;margin-top:18px">
        <button class="btn" data-act="catalog">📚 Tous les plats (${nDish})</button>
        <button class="btn" data-act="new-dish">＋ Mon plat</button>
        <button class="btn" data-act="foods">🥕 Aliments & favoris</button></div>
      <p class="small muted" style="text-align:center">Sur une puce (🍗 🍚 🥦) : appui court = changer · appui long = choisir dans la liste</p>`;
    return h;
  }
  function ideaCard(e, i) {
    const d = dish(e.dish_id);
    return `<article class="card idea" data-i="${i}">
      <div class="idea-head"><span class="ie">${esc(entryEmoji(e))}</span><div style="flex:1;min-width:0"><h3>${esc(entryTitle(e))}</h3>${metaHTML(e)}</div>
        <button class="icon-btn star ${d?.favorite ? 'on' : ''}" data-act="fav-dish" data-id="${d?.id}" aria-label="Favori">${d?.favorite ? '⭐' : '☆'}</button></div>
      ${chipsHTML(e)}
      <div class="idea-foot"><button class="btn small ghost" data-act="reroll" data-i="${i}">🔀</button><span class="spacer"></span>
        <button class="btn small primary" data-act="plan-idea" data-i="${i}">📅 Planifier</button></div></article>`;
  }

  // ================================================================ COURSES
  /** Les listes, à la place du titre : un appui pour changer, un appui sur la liste ouverte pour la régler. */
  function listBarHTML() {
    const cur = curList();
    return `<h1 class="sr-only">Courses : ${esc(cur.name)}</h1><div class="l-bar"><div class="chips chips-scroll" role="group" aria-label="Mes listes">${lists().map((l) => {
      const n = listItems(l).filter((x) => !x.checked).length; const on = l.id === cur.id;
      return `<button class="l-tab ${on ? 'on' : ''}" data-act="${on ? 'list-edit' : 'list'}" data-id="${l.id}" ${on ? `aria-current="true" aria-label="${esc(l.name)} : renommer ou régler cette liste"` : ''}>
        <span class="le">${esc(l.emoji)}</span><span class="ellipsis">${esc(l.name)}</span>${on ? '<span class="lm" aria-hidden="true">✏️</span>' : n ? `<b class="ln">${n}</b>` : ''}</button>`;
    }).join('')}</div><button class="btn small" data-act="list-new" aria-label="Nouvelle liste">＋${lists().length > 1 ? '' : ' Liste'}</button></div>`;
  }
  function storeBarHTML() {
    if (!curList().by_store) return '';
    if (!stores().length) return '<div class="st-bar"><button class="btn small" data-act="stores">🏬 Ajouter mes magasins</button></div>';
    const todo = listItems().filter((x) => !x.checked); const cur = curStore();
    const tab = (id, emo, name, n, c) => `<button class="st-tab ${(cur?.id ?? null) === id ? 'on' : ''}" aria-pressed="${(cur?.id ?? null) === id}" data-act="store" data-id="${id ?? ''}" ${c ? `style="--c:${esc(c)}"` : ''}>
      ${emo ? `<span aria-hidden="true">${esc(emo)}</span>` : ''}<span class="ellipsis">${esc(name)}</span><b>${n}</b></button>`;
    return `<div class="st-bar"><div class="chips chips-scroll" role="group" aria-label="Magasin">${tab(null, '', 'Tout', todo.length)}${stores().map((s) =>
      tab(s.id, s.emoji, s.name, todo.filter((x) => x.store_id === s.id).length, s.color)).join('')}</div>
      <button class="icon-btn" data-act="stores" aria-label="Régler mes magasins">⚙️</button></div>`;
  }
  /** Articles regroupés par rayon, dans l'ordre des rayons */
  function shelvesHTML(items) {
    const known = [...M.data.shelves, ['Divers', '🛒']].filter((x, i, a) => a.findIndex((y) => y[0] === x[0]) === i);
    const section = (emo, name, list) => (list.length ? `<section class="shelf"><h3>${emo} ${esc(name)}</h3>${list.map(shopRow).join('')}</section>` : '');
    return known.map(([sh, emo]) => section(emo, sh, items.filter((x) => (x.shelf || 'Divers') === sh))).join('')
      + section('🛒', 'Autres', items.filter((x) => x.shelf && !known.some(([s]) => s === x.shelf)));
  }
  function viewShopping() {
    const L = curList(); const S = curStore();
    const items = visibleItems();
    const todo = items.filter((x) => !x.checked); const done = items.filter((x) => x.checked);
    const lg = M.data.settings.last_generated;
    let h = `${storeBarHTML()}${addBarHTML('shop')}
      <div class="m-actions"><button class="btn primary" data-act="gen">✨ Depuis les menus</button>
        ${todo.length ? '<button class="btn" data-act="share">📤 Partager</button>' : ''}</div>
      ${lg && (lg.list_id ?? lists()[0]?.id) === L.id ? `<div class="small muted" style="margin:-4px 0 10px">Dernière génération : semaine du ${esc(fmtDay(lg.from, { day: 'numeric', month: 'short' }))}</div>` : ''}`;
    if (!todo.length) {
      const place = S ? ` chez ${S.name}` : '';
      h += done.length
        ? `<div class="empty card"><span class="big">🎉</span>Tout est dans le caddie${esc(place)} !</div>`
        : `<div class="empty card"><span class="big">${esc(S?.emoji || L.emoji)}</span>${S ? `Rien à acheter${esc(place)}.` : 'La liste est vide.'}<br><span class="small">Ajoute un article ci-dessus ou génère-la depuis les menus.</span></div>`;
    }
    const anywhere = todo.filter((x) => !storeById(x.store_id));
    const block = (emo, name, list, c = 'var(--muted)', id = '') => (list.length ? `<div class="st-block" style="--c:${esc(c)}">
      <h2 class="st-head">${id ? `<button data-act="store" data-id="${id}" aria-label="N'afficher que ${esc(name)}">` : '<span>'}${esc(emo)} ${esc(name)} <b>${list.length}</b>${id ? '<i aria-hidden="true">›</i></button>' : '</span>'}</h2>${shelvesHTML(list)}</div>` : '');
    if (!hasStores(L)) h += shelvesHTML(todo);
    else if (S) h += shelvesHTML(todo.filter((x) => x.store_id === S.id)) + block('📍', 'N\'importe où', anywhere);
    else h += stores().map((s) => block(s.emoji, s.name, todo.filter((x) => x.store_id === s.id), s.color, s.id)).join('') + block('📍', 'N\'importe où', anywhere);
    if (done.length) {
      h += `<section class="shelf done"><h3 class="row"><button class="link-btn" data-act="toggle-done" aria-expanded="${M.showChecked}">${M.showChecked ? '▾' : '▸'} ✅ Dans le caddie (${done.length})</button></h3>
        ${M.showChecked ? done.map(shopRow).join('') : ''}
        <div class="m-actions"><button class="btn" data-act="done-pantry">🏠 Ranger au placard</button><button class="btn ghost" data-act="done-clear">🗑️ Retirer de la liste</button></div></section>`;
    }
    if (S && !todo.length) { // magasin terminé : au suivant
      h += `<div class="next-stores">${stores().filter((s) => s !== S).map((s) => [s, listItems().filter((x) => !x.checked && x.store_id === s.id).length]).filter(([, n]) => n)
        .map(([s, n]) => `<button class="btn" data-act="store" data-id="${s.id}">${esc(s.emoji)} Encore ${n} article${n > 1 ? 's' : ''} chez ${esc(s.name)} ›</button>`).join('')}</div>`;
    }
    return h;
  }
  function shopRow(x) {
    const s = storeById(x.store_id);
    return `<div class="s-row ${x.checked ? 'checked' : ''}" data-id="${x.id}">
      <button class="tick" data-act="shop-check" data-id="${x.id}" aria-label="${x.checked ? 'Décocher' : 'Cocher'} ${esc(x.name)}">${x.checked ? '✓' : ''}</button>
      <button class="s-main" data-act="shop-edit" data-id="${x.id}"><span class="se">${esc(x.emoji || '🛒')}</span>
        <span class="sn">${esc(x.name)}${x.note ? `<small>${esc(x.note)}</small>` : ''}</span>
        ${x.qty != null ? `<span class="qty">${esc(fmtQty(x.qty, x.unit))}</span>` : ''}</button>
      ${hasStores(curList()) && !x.checked ? `<button class="st-dot" style="--c:${esc(s?.color || 'var(--muted)')}" data-act="shop-store" data-id="${x.id}" aria-label="${esc(x.name)} : ${esc(s?.name || 'n\'importe où')}, changer de magasin">${esc(s?.emoji || '📍')}</button>` : ''}
    </div>`;
  }
  function addBarHTML(kind) {
    const list = foods().map((f) => `<option value="${esc(f.name)}">`).join('');
    return `<form class="add-bar card" data-form="${kind}">
      <input type="text" name="n" list="foods-dl" placeholder="${kind !== 'shop' ? 'Ajouter au placard…' : curStore() ? `Chez ${esc(curStore().name)}…` : 'Ajouter…'}" enterkeyhint="done" required>
      <input type="text" name="q" inputmode="decimal" placeholder="Qté" class="qinput">
      <button class="btn primary" aria-label="Ajouter">＋</button>
      ${kind === 'pantry' ? `<div class="locs">${Object.entries(LOCS).map(([k, [e, l]]) => `<label class="chip"><input type="radio" name="loc" value="${k}" ${k === (localStorage.getItem('repas_loc') || 'placard') ? 'checked' : ''} hidden>${e} ${l}</label>`).join('')}</div>` : ''}
      <datalist id="foods-dl">${list}</datalist></form>`;
  }

  // ================================================================ PLACARD
  function viewPantry() {
    const items = M.data.pantry;
    let h = `${addBarHTML('pantry')}
      <div class="m-actions"><button class="btn primary" data-act="ideas-pantry">💡 Idées avec ce que j'ai</button></div>`;
    if (!items.length) h += '<div class="empty card"><span class="big">🏠</span>Rien d\'enregistré.<br><span class="small">Pratique pour ne pas racheter ce qu\'on a, et pour des idées de repas avec ce qui reste.</span></div>';
    const tk = todayKey();
    for (const [loc, [e, l]] of Object.entries(LOCS)) {
      const list = items.filter((x) => x.location === loc);
      if (!list.length) continue;
      h += `<section class="shelf"><h3>${e} ${l}</h3>${list.map((x) => {
        const soon = x.expires_on && x.expires_on <= addDays(tk, 2);
        return `<div class="s-row" data-id="${x.id}">
          <button class="s-main" data-act="pantry-edit" data-id="${x.id}"><span class="se">${esc(x.emoji || '📦')}</span>
            <span class="sn">${esc(x.name)}${x.expires_on ? `<small class="${soon ? 'late' : ''}">${soon ? '⚠️ ' : ''}à consommer avant le ${esc(fmtDay(x.expires_on, { day: 'numeric', month: 'short' }))}</small>` : ''}</span>
            ${x.qty != null ? `<span class="qty">${esc(fmtQty(x.qty, x.unit))}</span>` : ''}</button>
          ${x.qty != null ? `<button class="icon-btn" data-act="pantry-dec" data-id="${x.id}" aria-label="Moins">➖</button>` : `<button class="icon-btn" data-act="pantry-del" data-id="${x.id}" aria-label="Fini">✓</button>`}
        </div>`;
      }).join('')}</section>`;
    }
    return h;
  }

  // ================================================================ RÉGLAGES
  function viewSettings() {
    const st = M.data.settings;
    const order = [1, 2, 3, 4, 5, 6, 0];
    const L = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
    return `<div class="grid grid-2">
      <section class="card stack"><h2>🧩 Affichage</h2>
        <label class="check"><input type="checkbox" data-set="enabled" ${st.enabled ? 'checked' : ''}> Afficher « Repas » dans le menu principal</label>
        <label class="check"><input type="checkbox" data-set="on_display" ${st.on_display ? 'checked' : ''}> 📺 Repas du jour sur l'écran de la maison</label>
        <div class="small muted" style="margin-top:-6px">« Ce midi : 🍝 Pâtes bolognaise · Ce soir : 🥧 Quiche aux poireaux »</div>
        <label class="check"><input type="checkbox" data-set="in_planning" ${st.in_planning ? 'checked' : ''}> 🗓️ Repas dans le planning et la page Aujourd'hui</label>
        <div class="row"><label class="field" style="flex:1">Heure du midi<input type="time" data-time="midi" value="${esc(st.times.midi)}"></label>
          <label class="field" style="flex:1">Heure du soir<input type="time" data-time="soir" value="${esc(st.times.soir)}"></label></div></section>
      <section class="card stack"><h2>📅 Repas à prévoir</h2>
        <div class="small muted">Les jours cochés apparaissent dans la semaine et sont remplis par « ✨ Compléter ». Ex. pas de midi en semaine (cantine).</div>
        <table class="slot-grid"><tr><th></th>${order.map((d) => `<th>${L[d]}</th>`).join('')}</tr>
          ${SLOTS.map((s) => `<tr><td>${SLOT_L[s]}</td>${order.map((d) => `<td><input type="checkbox" data-slot="${s}" data-d="${d}" ${st.slots[s].includes(d) ? 'checked' : ''}></td>`).join('')}</tr>`).join('')}</table>
        <div class="row"><span style="flex:1;font-weight:700">👥 Personnes par repas</span>
          <div class="stepper"><button data-act="serv" data-n="-1">−</button><b>${st.servings}</b><button data-act="serv" data-n="1">+</button></div></div>
        <div class="small muted">Sert à calculer les quantités de la liste de courses (modifiable repas par repas).</div></section>
      <section class="card"><div class="row" style="margin-bottom:6px"><h2>📋 Modèles de semaine</h2></div>${M.data.templates.length ? M.data.templates.map((t) => `
        <div class="list-row"><span style="font-size:1.4rem">${esc(t.emoji)}</span><div style="flex:1"><b>${esc(t.name)}</b><div class="small muted">${Object.values(t.days).reduce((n, d) => n + Object.keys(d).length, 0)} repas</div></div>
          <button class="icon-btn" data-act="tpl-rename" data-id="${t.id}" aria-label="Renommer">✏️</button><button class="icon-btn" data-act="tpl-del" data-id="${t.id}" aria-label="Supprimer">🗑️</button></div>`).join('')
    : '<div class="empty small">Aucun modèle. Dans « Semaine », prépare une semaine type puis 📋 Modèles → Enregistrer.</div>'}</section>
      <section class="card stack"><h2>📚 Catalogue</h2>
        <div class="small muted">${dishes().length} plats et ${foods().length} aliments, avec leur saison et leur rayon. Tout est modifiable.</div>
        <div class="row"><button class="btn" data-act="catalog">📚 Plats</button><button class="btn" data-act="foods">🥕 Aliments</button><button class="btn" data-act="new-dish">＋ Mon plat</button></div></section>
    </div>`;
  }

  // ================================================================ événements
  const onClick = async (ev) => {
    const b = ev.target.closest('[data-act]'); if (!b || !view.contains(b)) return;
    const a = b.dataset.act; const F = M.filters;
    try {
      if (a === 'wk') { M.weekStart = addDays(M.weekStart, Number(b.dataset.n)); draw(); }
      else if (a === 'open') await sheetMeal(b.dataset.k, b.dataset.s);
      else if (a === 'fill') await fillWeek();
      else if (a === 'clear') {
        const week = M.data.plan.filter((p) => p.date >= M.weekStart && p.date <= addDays(M.weekStart, 6));
        if (!week.length || !(await confirmBox(`Vider les ${week.length} repas de cette semaine ?`, 'Vider'))) return;
        await call('DELETE', `/plan?from=${M.weekStart}&to=${addDays(M.weekStart, 6)}`);
        await loadState();
        undoToast('Semaine vidée', async () => { await call('POST', '/plan/bulk', { entries: week.map((p) => ({ ...cleanEntry(p), date: p.date, slot: p.slot })), mode: 'replace' }); await loadState(); });
      } else if (a === 'templates') await sheetTemplates();
      else if (a === 'gen') await sheetGenerate();
      // filtres
      else if (a === 'fp') { F.prot = F.prot.includes(b.dataset.v) ? F.prot.filter((x) => x !== b.dataset.v) : [...F.prot, b.dataset.v]; refreshIdeas(); }
      else if (a === 'ftag-fer') { F.tag = 'fer'; saveFilters(); M.ideas = null; if (tab() !== 'idees') location.hash = '#/repas?t=idees'; else draw(); }
      else if (a === 'ftag') { F.tag = F.tag === b.dataset.v ? '' : b.dataset.v; refreshIdeas(); }
      else if (a === 'ft') { F.time = F.time === Number(b.dataset.v) ? 0 : Number(b.dataset.v); refreshIdeas(); }
      else if (a === 'fb') { F[b.dataset.v] = !F[b.dataset.v]; refreshIdeas(); }
      else if (a === 'freset') { Object.assign(F, { prot: [], time: 0, easy: false, healthy: false, fav: false, pantry: false, tag: '' }); refreshIdeas(); }
      else if (a === 'shuffle') { M.rk.clear(); refreshIdeas(); }
      else if (a === 'reroll') {
        const i = Number(b.dataset.i);
        const [e] = suggest(1, { exclude: M.ideas.map((x) => x.dish_id), q: M.q });
        if (e) { M.ideas[i] = e; draw(); } else toast('Plus d\'autre idée avec ces filtres');
      } else if (a === 'plan-idea') await planIdea(M.ideas[Number(b.dataset.i)]);
      else if (a === 'fav-dish') await toggleFavDish(Number(b.dataset.id));
      else if (a === 'catalog') await sheetCatalog();
      else if (a === 'new-dish') await sheetDish();
      else if (a === 'foods') await sheetFoods();
      else if (a === 'ideas-pantry') { Object.assign(F, { pantry: true }); saveFilters(); M.ideas = null; location.hash = '#/repas?t=idees'; }
      // courses
      else if (a === 'shop-check') {
        const it = M.data.shopping.find((x) => x.id === Number(b.dataset.id));
        it.checked = !it.checked; draw(); if (it.checked && navigator.vibrate) navigator.vibrate(10);
        await call('PUT', `/shopping/${it.id}`, { checked: it.checked });
      } else if (a === 'shop-edit') await sheetShopItem(M.data.shopping.find((x) => x.id === Number(b.dataset.id)));
      else if (a === 'shop-store') await sheetStoreOf(M.data.shopping.find((x) => x.id === Number(b.dataset.id)));
      else if (a === 'list') { showList(Number(b.dataset.id)); M.showChecked = false; draw(); window.scrollTo(0, 0); }
      else if (a === 'store') { showStore(b.dataset.id ? Number(b.dataset.id) : null); draw(); window.scrollTo(0, 0); }
      else if (a === 'list-new') await sheetList();
      else if (a === 'list-edit') await sheetList(curList());
      else if (a === 'stores') await sheetStores();
      else if (a === 'toggle-done') { M.showChecked = !M.showChecked; draw(); }
      else if (a === 'done-pantry' || a === 'done-clear') {
        const r = await call('POST', '/shopping/done', { toPantry: a === 'done-pantry', list_id: curList().id, store_id: curStore()?.id });
        toast(a === 'done-pantry' ? `🏠 ${r.removed} article(s) rangé(s) au placard` : `${r.removed} article(s) retiré(s)`);
        await loadState();
      } else if (a === 'share') await shareList();
      // placard
      else if (a === 'pantry-edit') await sheetPantryItem(M.data.pantry.find((x) => x.id === Number(b.dataset.id)));
      else if (a === 'pantry-dec') {
        const it = M.data.pantry.find((x) => x.id === Number(b.dataset.id));
        const q = Math.max(0, it.qty - stepOf(it.qty, it.unit));
        await call('PUT', `/pantry/${it.id}`, { qty: q });
        if (q <= 0) toast(`${it.name} : terminé`);
        await loadState();
      } else if (a === 'pantry-del') { await call('DELETE', `/pantry/${b.dataset.id}`); await loadState(); }
      // réglages
      else if (a === 'serv') { await saveSettings({ servings: M.data.settings.servings + Number(b.dataset.n) }); }
      else if (a === 'tpl-del') {
        if (!(await confirmBox('Supprimer ce modèle ?'))) return;
        await call('DELETE', `/templates/${b.dataset.id}`); await loadState();
      } else if (a === 'tpl-rename') {
        const t = M.data.templates.find((x) => x.id === Number(b.dataset.id));
        const r = await askTemplateName(t);
        if (r) { await call('PUT', `/templates/${t.id}`, r); await loadState(); }
      }
    } catch (e) { toast(e.message, true); }
  };
  function refreshIdeas() { saveFilters(); M.ideas = null; draw(); }

  // appuis courts / longs : dés du planning, puces des idées
  bindPress(view, async (t, long) => {
    try {
      if (t.dataset.press === 'dice') {
        if (long) await sheetMeal(t.dataset.k, t.dataset.s, { pickList: true });
        else await dice(t.dataset.k, t.dataset.s);
        return;
      }
      const card = t.closest('.idea');
      if (card) {
        const e = M.ideas[Number(card.dataset.i)];
        if (await pressChip(e, t, long)) draw();
      }
    } catch (e) { toast(e.message, true); }
  });

  const onInput = (ev) => {
    if (ev.target.classList.contains('q')) {
      clearTimeout(onInput.t);
      onInput.t = setTimeout(() => { M.q = ev.target.value; M.ideas = null; draw(); const q = view.querySelector('.q'); q.focus(); q.setSelectionRange(q.value.length, q.value.length); }, 300);
    }
  };
  const onChange = async (ev) => {
    const t = ev.target;
    try {
      if (t.dataset.set) await saveSettings({ [t.dataset.set]: t.checked });
      else if (t.dataset.time) await saveSettings({ times: { [t.dataset.time]: t.value } });
      else if (t.dataset.slot) {
        const slots = structuredClone(M.data.settings.slots);
        const d = Number(t.dataset.d); const s = t.dataset.slot;
        slots[s] = t.checked ? [...slots[s], d] : slots[s].filter((x) => x !== d);
        await saveSettings({ slots });
      } else if (t.name === 'loc') localStorage.setItem('repas_loc', t.value);
    } catch (e) { toast(e.message, true); }
  };
  const onSubmit = async (ev) => {
    const f = ev.target.closest('form[data-form]'); if (!f) return;
    ev.preventDefault();
    const n = f.elements.n.value.trim(); if (!n) return;
    const raw = f.elements.q.value.trim();
    // « 2 kg », « 500 g », « 3 »
    const mq = raw.match(/^([\d.,]+)\s*([a-zA-Zéèû]*)$/);
    let qty = mq ? Number(mq[1].replace(',', '.')) : null; let unit = mq && mq[2] ? mq[2].toLowerCase() : null;
    if (unit === 'kg') { qty *= 1000; unit = 'g'; } else if (unit === 'l') { qty *= 1000; unit = 'ml'; } else if (unit === 'cl') { qty *= 10; unit = 'ml'; }
    const single = (v) => norm(v).trim().split(/\s+/).map((w) => (w.length > 3 ? w.replace(/[sx]$/, '') : w)).join(' '); // « tomates » = « Tomate »
    const fd = foods().find((x) => norm(x.name) === norm(n)) || foods().find((x) => single(x.name) === single(n));
    if (qty != null && !unit) unit = fd ? (['g', 'ml'].includes(fd.unit) ? (qty >= 20 ? fd.unit : 'pièce') : fd.unit) : 'pièce';
    try {
      let where = '';
      if (f.dataset.form === 'shop') {
        const S = curStore();
        const { item } = await call('POST', '/shopping', { name: n, qty, unit, food_id: fd?.id, list_id: curList().id, ...(S ? { store_id: S.id } : {}) });
        const s = hasStores(curList()) && storeById(item.store_id);
        where = s ? ` · ${s.emoji} ${s.name}` : '';
      }
      else await call('POST', '/pantry', { name: n, qty, unit, food_id: fd?.id, location: f.elements.loc.value });
      f.reset();
      await loadState();
      const input = view.querySelector('.add-bar input[name=n]'); if (input) input.focus();
      toast(`${fd?.emoji || '✓'} ${n} ajouté${where}`);
    } catch (e) { toast(e.message, true); }
  };
  async function saveSettings(patch) {
    M.data.settings = await call('PUT', '/settings', patch);
    saveCache(); toast('Enregistré ✓');
    if ('enabled' in patch) { state.me.modules = { ...(state.me.modules || {}), meals: patch.enabled }; document.dispatchEvent(new Event('modules-changed')); }
    draw();
  }
  async function toggleFavDish(id) {
    const d = dish(id); if (!d) return;
    const row = await call('PUT', `/dishes/${id}`, { favorite: !d.favorite });
    Object.assign(d, row); saveCache(); draw();
    toast(row.favorite ? '⭐ Ajouté aux favoris' : 'Retiré des favoris');
  }
  async function planIdea(e) {
    const r = await pickSlot(e);
    if (!r) return;
    await savePlan(r.k, r.s, cleanEntry(e));
    toast(`📅 ${fmtDay(r.k, { weekday: 'long', day: 'numeric' })} ${SLOT_L[r.s].toLowerCase()} : ${entryTitle(e)}`);
    draw();
  }
  async function shareList() {
    const L = curList(); const S = curStore();
    const todo = visibleItems().filter((x) => !x.checked);
    const line = (x) => `☐ ${x.name}${x.qty != null ? ` (${fmtQty(x.qty, x.unit).replace('× ', '')})` : ''}`;
    const groups = !hasStores(L) || S ? [['', todo]]
      : [...stores().map((s) => [`\n${s.emoji} ${s.name}\n`, todo.filter((x) => x.store_id === s.id)]), ['\n📍 N\'importe où\n', todo.filter((x) => !storeById(x.store_id))]];
    const text = `${L.emoji} ${L.name}${S ? ` · ${S.name}` : ''}\n${groups.filter(([, g]) => g.length).map(([t, g]) => t + g.map(line).join('\n')).join('\n')}`;
    if (navigator.share) { try { await navigator.share({ title: L.name, text }); return; } catch { /* annulé */ } }
    await navigator.clipboard.writeText(text); toast('Liste copiée 📋');
  }

  view.addEventListener('click', onClick);
  view.addEventListener('input', onInput);
  view.addEventListener('change', onChange);
  view.addEventListener('submit', onSubmit);

  // temps réel : l'autre parent coche la liste au supermarché, ou prépare les menus
  let reloadT;
  const es = new EventSource('/api/health/events');
  es.addEventListener('change', (ev) => {
    const d = JSON.parse(ev.data);
    if (!['meals', 'shopping', 'pantry'].includes(d.kind)) return;
    clearTimeout(reloadT);
    reloadT = setTimeout(() => loadState().catch(() => {}), 300);
    if (d.by && d.by !== state.me?.email) toast(`${firstName(d.by)} a mis à jour ${{ meals: 'les menus', shopping: 'les courses', pantry: 'le placard' }[d.kind]}`);
  });
  const onVisible = () => { if (!document.hidden) loadState().catch(() => {}); };
  document.addEventListener('visibilitychange', onVisible);

  return () => {
    es.close(); clearTimeout(reloadT);
    view.removeEventListener('click', onClick); view.removeEventListener('input', onInput);
    view.removeEventListener('change', onChange); view.removeEventListener('submit', onSubmit);
    document.removeEventListener('visibilitychange', onVisible);
    rerender = () => {};
  };

  // ================================================================ fiches (bottom sheets)
  /** Fiche d'un repas du planning : composition modifiable, autres idées, restes / cantine… */
  async function sheetMeal(k, s, { pickList = false } = {}) {
    const existing = planOf(k, s);
    let e = existing ? { ...cleanEntry(existing), veg_ids: [...existing.veg_ids] } : suggest(1, { k })[0] || { kind: 'text', title: '' };
    const seen = e.dish_id ? [e.dish_id] : [];
    const def = M.data.settings.servings;
    const body = el('<div class="meal-sheet"></div>');
    const paint = () => {
      const d = dish(e.dish_id);
      body.innerHTML = `
        <div class="ms-card ${e.kind !== 'dish' ? 'special' : ''}">
          <span class="ms-emo">${esc(entryEmoji(e))}</span>
          <div style="flex:1;min-width:0">${e.kind === 'text'
    ? `<input type="text" class="ms-title" maxlength="120" placeholder="Ex. : Crêpes party, soupe de mamie…" value="${esc(e.title || '')}">`
    : `<h3>${esc(entryTitle(e))}</h3>${metaHTML(e)}`}</div>
          ${d ? `<button type="button" class="icon-btn star" data-x="fav" aria-label="Favori">${d.favorite ? '⭐' : '☆'}</button>` : ''}</div>
        ${chipsHTML(e, { k })}
        <div class="ms-actions">
          <button type="button" class="btn" data-press="other">🎲 Autre idée</button>
          <button type="button" class="btn" data-x="choose">🔍 Choisir un plat</button></div>
        ${d?.notes ? `<div class="ms-notes small">📝 ${esc(d.notes)}</div>` : ''}
        <div class="envie-pick"><span class="small muted">Envie de…</span><div class="f-row">${colls().map((c) => `<button type="button" class="chip" data-x="envie" data-v="${c.key}">${c.e} ${esc(c.n)}</button>`).join('')}</div></div>
        <div class="specials">${M.data.specials.map((x) => `<button type="button" class="chip ${e.kind === 'special' && e.special === x.key ? 'on' : ''}" data-x="special" data-v="${x.key}">${x.e} ${esc(x.n)}</button>`).join('')}
          <button type="button" class="chip ${e.kind === 'text' ? 'on' : ''}" data-x="text">✏️ Texte libre</button></div>
        ${e.kind === 'dish' ? `<div class="row"><span style="flex:1;font-weight:700">👥 Personnes</span>
          <div class="stepper"><button type="button" data-x="serv" data-n="-1">−</button><b>${e.servings || def}</b><button type="button" data-x="serv" data-n="1">+</button></div></div>` : ''}
        <label class="field">Note<input type="text" class="ms-note" maxlength="300" placeholder="Décongeler la veille, doubler pour le lendemain…" value="${esc(e.note || '')}"></label>
        <div class="small muted">🎲 et puces : appui court = au suivant · appui long = choisir dans une liste</div>`;
    };
    paint();
    const keepInputs = () => {
      const t = body.querySelector('.ms-title'); if (t) e.title = t.value;
      e.note = body.querySelector('.ms-note')?.value || null;
    };
    bindPress(body, async (t, long) => {
      keepInputs();
      if (t.dataset.press === 'other') {
        if (long) {
          const r = await pickSuggestion(k, seen);
          if (r) { e = { ...r, servings: e.servings, note: e.note }; if (r.dish_id) seen.push(r.dish_id); }
        } else {
          const [r] = suggest(1, { k, exclude: seen });
          if (!r) { seen.length = 0; toast('Tour complet des idées 🔁'); return; }
          seen.push(r.dish_id); e = { ...r, servings: e.servings, note: e.note };
        }
        paint(); return;
      }
      if (e.kind !== 'dish') return;
      if (await pressChip(e, t, long, k)) paint();
    });
    body.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-x]'); if (!b) return;
      keepInputs();
      const x = b.dataset.x;
      if (x === 'choose') {
        const d = await pickDish();
        if (d) { e = { ...(resolveDish(d, { k, strict: false })), servings: e.servings, note: e.note }; seen.push(d.id); }
      } else if (x === 'envie') {
        const c = coll(b.dataset.v);
        const F2 = { ...M.filters, tag: b.dataset.v };
        let [r] = suggest(1, { k, exclude: seen, F: F2 });
        // trop filtré ? on garde l'envie et la saison, on oublie les autres filtres
        if (!r) [r] = suggest(1, { k, exclude: seen, F: { ...F2, prot: [], time: 0, easy: false, healthy: false, fav: false, pantry: false } });
        if (!r) { seen.splice(0, seen.length, ...(e.dish_id ? [e.dish_id] : [])); toast(`Plus d'autre idée « ${c?.n} » pour ce jour 🔁`); return; }
        seen.push(r.dish_id); e = { ...r, servings: e.servings, note: e.note };
      } else if (x === 'special') e = { kind: 'special', special: b.dataset.v, note: e.note };
      else if (x === 'text') e = { kind: 'text', title: e.kind === 'text' ? e.title : '', note: e.note };
      else if (x === 'serv') e.servings = Math.max(1, Math.min(30, (e.servings || def) + Number(b.dataset.n)));
      else if (x === 'fav') { await toggleFavDish(e.dish_id); }
      paint();
    });
    const actions = [];
    if (existing) actions.push({ label: '🗑️ Retirer', cls: 'danger left', onClick: async () => { await deletePlan(k, s); } });
    actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
      keepInputs();
      if (e.kind === 'text' && !e.title?.trim()) throw new Error('Écris le repas prévu');
      if (e.servings === def) e.servings = null;
      await savePlan(k, s, cleanEntry(e));
    } });
    const title = `${fmtDay(k, { weekday: 'long', day: 'numeric', month: 'short' })} · ${SLOT_L[s]}`;
    if (pickList) {
      const r = await pickSuggestion(k, seen);
      if (!r) return;
      e = { ...r, servings: existing?.servings ?? null, note: existing?.note ?? null }; paint();
    }
    await modal({ title: title[0].toUpperCase() + title.slice(1), body, actions });
    draw();
  }

  /** Liste de suggestions (appui long sur 🎲) */
  async function pickSuggestion(k, exclude = []) {
    const list = suggest(10, { k, exclude });
    if (!list.length) { toast('Aucune idée avec ces filtres', true); return null; }
    const body = el(`<div class="pick-list">${list.map((e, i) => `<button type="button" class="pick-row" data-i="${i}"><span class="pe">${esc(entryEmoji(e))}</span>
      <span style="flex:1;min-width:0"><b>${esc(entryTitle(e))}</b>${chipsHTML(e, { interactive: false, k })}</span></button>`).join('')}</div>`);
    return new Promise((resolve) => {
      let chosen = null;
      body.addEventListener('click', (ev) => { const r = ev.target.closest('.pick-row'); if (!r) return; chosen = list[Number(r.dataset.i)]; body.closest('.modal-back').querySelector('[data-close]').click(); });
      modal({ title: '🎲 Idées pour ce repas', body, actions: [] }).then(() => resolve(chosen));
    });
  }

  /** Choisir un plat du catalogue (recherche, favoris d'abord) */
  async function pickDish() {
    let q = ''; let favOnly = false; let tag = '';
    const body = el(`<div class="stack"><input type="search" class="pq" placeholder="🔍 Un plat, un ingrédient, « plateau », « soupe »…">
      <div class="f-row"><button type="button" class="chip" data-fav>⭐ Favoris</button>${tagChips()}</div><div class="pick-list"></div></div>`);
    let chosen = null;
    const paintList = () => {
      const qn = norm(q);
      const list = dishes().filter((d) => (!favOnly || d.favorite) && (!tag || (d.tags || []).includes(tag)))
        .map((d) => ({ d, t: d.name || entryTitle({ kind: 'dish', dish_id: d.id, protein_id: d.protein_id, starch_id: d.starch_id, veg_ids: d.veg_ids }) }))
        .filter(({ d, t }) => !qn || norm(`${t} ${dishText(d)}`).includes(qn))
        .sort((a, b) => (b.d.favorite - a.d.favorite) || a.t.localeCompare(b.t, 'fr'));
      body.querySelector('.pick-list').innerHTML = list.map(({ d, t }) => `<button type="button" class="pick-row" data-id="${d.id}"><span class="pe">${esc(d.name ? d.emoji : food(d.protein_id)?.emoji || d.emoji)}</span>
        <span style="flex:1;min-width:0"><b>${esc(t)}</b><span class="small muted"> · ${d.minutes} min${d.effort === 1 ? ' · 👌' : ''}${d.healthy ? ' · 🥗' : ''}</span></span>${d.favorite ? '⭐' : ''}</button>`).join('') || '<div class="empty small">Aucun plat</div>';
    };
    paintList();
    body.querySelector('.pq').addEventListener('input', (ev) => { q = ev.target.value; paintList(); });
    body.querySelector('[data-fav]').addEventListener('click', (ev) => { favOnly = !favOnly; ev.target.classList.toggle('on', favOnly); paintList(); });
    body.addEventListener('click', (ev) => {
      const tg = ev.target.closest('[data-tag]');
      if (tg) { tag = toggleTagChip(body, tg, tag); paintList(); return; }
      const r = ev.target.closest('.pick-row'); if (!r) return; chosen = dish(r.dataset.id); body.closest('.modal-back').querySelector('[data-close]').click();
    });
    await modal({ title: '🔍 Choisir un plat', body, actions: [] });
    return chosen;
  }

  /** Choisir un aliment pour un emplacement (appui long sur une puce). undefined = annulé, null = retirer */
  async function pickFood(slot, cur, ctx = {}) {
    const m = ctx.m || month();
    let q = ''; let all = !M.filters.season;
    const lbl = { p: 'une protéine', f: 'un féculent', l: 'un légume' }[slot];
    const body = el(`<div class="stack"><input type="search" class="pq" placeholder="🔍 Rechercher">
      <div class="chips"><button type="button" class="chip ${all ? 'on' : ''}" data-all>🗓️ Hors saison aussi</button>
        ${cur != null ? '<button type="button" class="chip" data-none>🚫 Retirer</button>' : ''}
        <button type="button" class="chip" data-new>＋ Nouvel aliment</button></div><div class="pick-grid"></div></div>`);
    let result; let pending = null;
    const close = () => body.closest('.modal-back').querySelector('[data-close]').click();
    const paintList = () => {
      const qn = norm(q);
      const list = slotFoods(slot, { m, season: !all && !qn }).filter((f) => !qn || norm(f.name).includes(qn))
        .sort((a, b) => (b.favorite - a.favorite) || (pantryHas(b.id) - pantryHas(a.id)) || (inSeason(b, m) - inSeason(a, m)) || a.name.localeCompare(b.name, 'fr'));
      body.querySelector('.pick-grid').innerHTML = list.map((f) => `<button type="button" class="pf ${f.id === cur ? 'on' : ''}" data-id="${f.id}">
        <span class="pfe">${esc(f.emoji)}</span><span class="pfn">${esc(f.name)}</span>
        <span class="pff">${f.favorite ? '⭐' : ''}${pantryHas(f.id) ? '🏠' : ''}${inSeason(f, m) && f.months ? '🌱' : ''}${!inSeason(f, m) ? '⏳' : ''}</span></button>`).join('') || '<div class="empty small">Rien ne correspond</div>';
    };
    paintList();
    body.querySelector('.pq').addEventListener('input', (ev) => { q = ev.target.value; paintList(); });
    body.querySelector('[data-all]').addEventListener('click', (ev) => { all = !all; ev.target.classList.toggle('on', all); paintList(); });
    body.querySelector('[data-none]')?.addEventListener('click', () => { result = null; close(); });
    body.querySelector('[data-new]').addEventListener('click', () => {
      pending = sheetFood(null, { cat: slot === 'p' ? 'proteine' : slot === 'f' ? 'feculent' : 'legume', name: q }).then((f) => { if (f) result = f.id; });
      close();
    });
    body.addEventListener('click', (ev) => { const r = ev.target.closest('.pf'); if (!r) return; result = Number(r.dataset.id); close(); });
    await modal({ title: `Choisir ${lbl}`, body, actions: [] });
    if (pending) await pending; // « Nouvel aliment » : on attend sa fiche
    return result;
  }

  /** Choisir le jour / repas où planifier une idée (2 semaines à venir) */
  async function pickSlot(e) {
    const tk = todayKey();
    const st = M.data.settings;
    let h = '<div class="slot-pick">';
    for (let i = 0; i < 14; i++) {
      const k = addDays(tk, i);
      const dow = fromKey(k).getDay();
      if (i === 7) h += '<div class="sp-sep">Semaine suivante</div>';
      h += `<div class="sp-day"><b class="cap">${esc(fmtDay(k, { weekday: 'short', day: 'numeric' }))}</b>${SLOTS.map((s) => {
        const p = planOf(k, s);
        if (!st.slots[s].includes(dow) && !p) return '<span></span>';
        return `<button type="button" class="sp ${p ? 'full' : ''}" data-k="${k}" data-s="${s}"><small>${SLOT_L[s]}</small>${p ? `${esc(entryEmoji(p))} ${esc(entryTitle(p))}` : '<span class="muted">libre</span>'}</button>`;
      }).join('')}</div>`;
    }
    const body = el(`${h}</div>`);
    let r = null;
    body.addEventListener('click', async (ev) => {
      const b = ev.target.closest('.sp'); if (!b) return;
      if (b.classList.contains('full') && !(await confirmBox('Remplacer le repas déjà prévu ?', 'Remplacer'))) return;
      r = { k: b.dataset.k, s: b.dataset.s };
      body.closest('.modal-back').querySelector('[data-close]').click();
    });
    await modal({ title: `📅 ${entryEmoji(e)} ${entryTitle(e)}`, body, actions: [] });
    return r;
  }

  /** Modèles : enregistrer la semaine affichée, appliquer un modèle */
  async function sheetTemplates() {
    const ws = M.weekStart;
    const nWeek = M.data.plan.filter((p) => p.date >= ws && p.date <= addDays(ws, 6)).length;
    const body = el(`<div class="stack">
      <button type="button" class="btn primary" data-save ${nWeek ? '' : 'disabled'}>💾 Enregistrer cette semaine comme modèle${nWeek ? ` (${nWeek} repas)` : ''}</button>
      <h3 style="margin-top:6px">Appliquer à la semaine du ${esc(fmtDay(ws, { day: 'numeric', month: 'long' }))}</h3>
      ${M.data.templates.length ? M.data.templates.map((t) => `<div class="tpl-row"><span class="pe">${esc(t.emoji)}</span><div style="flex:1;min-width:0"><b>${esc(t.name)}</b>
        <div class="small muted ellipsis">${Object.entries(t.days).sort().map(([, d]) => Object.values(d).map((x) => entryEmoji(x)).join('')).join(' · ')}</div></div>
        <button type="button" class="btn small" data-apply="${t.id}" data-mode="fill">Compléter</button>
        <button type="button" class="btn small" data-apply="${t.id}" data-mode="replace">Remplacer</button></div>`).join('')
    : '<div class="empty small">Aucun modèle pour l\'instant.</div>'}
      <div class="small muted">« Compléter » ne touche pas aux repas déjà prévus · « Remplacer » écrase la semaine.</div></div>`);
    let changed = false;
    const close = () => body.closest('.modal-back').querySelector('[data-close]').click();
    body.querySelector('[data-save]').addEventListener('click', async () => {
      const r = await askTemplateName();
      if (!r) return;
      try { await call('POST', '/templates', { ...r, from: ws }); toast('📋 Modèle enregistré'); changed = true; close(); } catch (err) { toast(err.message, true); }
    });
    body.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-apply]'); if (!b) return;
      const t = M.data.templates.find((x) => x.id === Number(b.dataset.apply));
      const entries = Object.entries(t.days).flatMap(([i, d]) => Object.entries(d).map(([s, x]) => ({ ...x, date: addDays(ws, Number(i)), slot: s })));
      try {
        const r = await call('POST', '/plan/bulk', { entries, mode: b.dataset.mode });
        toast(`${t.emoji} ${r.added} repas ajoutés`); changed = true; close();
      } catch (err) { toast(err.message, true); }
    });
    await modal({ title: '📋 Modèles de semaine', body, actions: [] });
    if (changed) await loadState();
  }
  async function askTemplateName(t = null) {
    let emo = t?.emoji || '📋';
    const choices = ['📋', '🏫', '🌴', '🎄', '☀️', '❄️', '🏃', '🥗', '💸', '⭐'];
    const body = el(`<div class="stack"><label class="field">Nom<input type="text" class="tn" maxlength="60" placeholder="Semaine d'école, vacances, semaine rapide…" value="${esc(t?.name || '')}"></label>
      <div class="chips">${choices.map((c) => `<button type="button" class="chip ${c === emo ? 'on' : ''}" data-e="${c}" style="font-size:1.3rem;padding:4px 10px">${c}</button>`).join('')}</div></div>`);
    body.addEventListener('click', (ev) => { const b = ev.target.closest('[data-e]'); if (!b) return; emo = b.dataset.e; body.querySelectorAll('[data-e]').forEach((x) => x.classList.toggle('on', x === b)); });
    return modal({ title: t ? 'Renommer le modèle' : 'Nouveau modèle', body, actions: [{ label: 'Annuler', value: null }, { label: 'OK', cls: 'primary', onClick: () => {
      const name = body.querySelector('.tn').value.trim();
      if (!name) throw new Error('Donne un nom');
      return { name, emoji: emo };
    } }] });
  }

  /** Générer la liste de courses : aperçu modifiable avant ajout */
  async function sheetGenerate() {
    const tk = todayKey();
    const ranges = [
      ['rest', 'Reste de la semaine', tk, addDays(mondayOf(tk), 6)],
      ['next', 'Semaine prochaine', addDays(mondayOf(tk), 7), addDays(mondayOf(tk), 13)],
      ['shown', `Semaine du ${fmtDay(M.weekStart, { day: 'numeric', month: 'short' })}`, M.weekStart, addDays(M.weekStart, 6)],
      ['7', '7 prochains jours', tk, addDays(tk, 6)],
    ].filter((r, i, a) => a.findIndex((x) => x[2] === r[2] && x[3] === r[3]) === i);
    let sel = ranges.find((r) => (M.weekStart > mondayOf(tk) ? r[2] === M.weekStart : r[0] === 'rest')) || ranges[0];
    let items = [];
    let target = curList();
    const body = el('<div class="stack gen"></div>');
    const paint = () => {
      const lg = M.data.settings.last_generated;
      const dup = lg && lg.from === sel[2] && lg.to === sel[3] && (lg.list_id ?? lists()[0]?.id) === target.id;
      const where = (it) => { const s = hasStores(target) && storeById(it.store_id); return s ? `${s.emoji} ${s.name} · ` : ''; };
      body.innerHTML = `${lists().length > 1 ? `<div class="chips" role="group" aria-label="Ajouter à la liste">${lists().map((l) => `<button type="button" class="chip ${l === target ? 'on' : ''}" aria-pressed="${l === target}" data-l="${l.id}">${esc(l.emoji)} ${esc(l.name)}</button>`).join('')}</div>` : ''}
        <div class="chips">${ranges.map((r) => `<button type="button" class="chip ${r === sel ? 'on' : ''}" data-r="${r[0]}">${esc(r[1])}</button>`).join('')}</div>
        ${dup ? `<div class="warn-box">Déjà générée pour cette période (${new Date(lg.at).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric' })}). Les quantités s'ajouteront aux articles existants.</div>` : ''}
        ${!items.length ? '<div class="empty small">Aucun repas prévu sur cette période (les restes, cantine… ne comptent pas).</div>'
    : `<div class="small muted">Décoche ce que tu as déjà, ajuste les quantités (± ou touche le nombre).</div>
      <div class="gen-list">${items.map((it, i) => `<div class="g-row ${it.on ? '' : 'off'}">
        <button type="button" class="tick ${it.on ? 'on' : ''}" data-tog="${i}">${it.on ? '✓' : ''}</button>
        <span class="se">${esc(it.emoji)}</span>
        <span class="sn">${esc(it.name)}<small>${esc(where(it))}${it.covered ? '🏠 déjà à la maison · ' : it.have != null ? `🏠 ${it.have === true ? 'en stock' : `${fmtQty(it.have, it.unit)} en stock`} · ` : ''}${esc(it.meals.join(', '))}</small></span>
        ${it.qty != null ? `<span class="stepper sm"><button type="button" data-q="${i}" data-n="-1">−</button><b>${esc(fmtQty(it.qty, it.unit))}</b><button type="button" data-q="${i}" data-n="1">+</button></span>` : ''}
      </div>`).join('')}</div>`}`;
    };
    const load = async () => {
      const list = await call('POST', '/shopping/preview', { from: sel[2], to: sel[3] });
      items = list.map((x) => ({ ...x, on: !x.covered, qty: x.covered ? x.needed : x.qty }));
      paint();
    };
    body.addEventListener('click', async (ev) => {
      const r = ev.target.closest('[data-r]'); if (r) { sel = ranges.find((x) => x[0] === r.dataset.r); await load(); return; }
      const l = ev.target.closest('[data-l]'); if (l) { target = lists().find((x) => x.id === Number(l.dataset.l)); paint(); return; }
      const t = ev.target.closest('[data-tog]'); if (t) { const it = items[Number(t.dataset.tog)]; it.on = !it.on; paint(); return; }
      const q = ev.target.closest('[data-q]');
      if (q) { const it = items[Number(q.dataset.q)]; const st = stepOf(it.qty, it.unit); it.qty = Math.max(st, Math.round((it.qty + Number(q.dataset.n) * st) * 100) / 100); it.on = true; paint(); }
    });
    await load();
    const r = await modal({ title: '🛒 Liste depuis les menus', body, actions: [{ label: 'Annuler', value: null }, { label: 'Ajouter à la liste', cls: 'primary', onClick: async () => {
      const chosen = items.filter((x) => x.on);
      if (!chosen.length) throw new Error('Rien de coché');
      await call('POST', '/shopping/bulk', { source: 'menu', from: sel[2], to: sel[3], list_id: target.id,
        items: chosen.map((x) => ({ food_id: x.food_id, name: x.name, qty: x.qty, unit: x.unit })) });
      return chosen.length;
    } }] });
    if (r) { showList(target.id); showStore(null); toast(`🛒 ${r} article(s) ajouté(s)`); await loadState(); if (tab() !== 'courses') location.hash = '#/repas?t=courses'; }
  }

  async function sheetShopItem(x) {
    if (!x) return;
    let qty = x.qty; let listId = x.list_id; let storeId = x.store_id;
    const body = el(`<div class="stack">
      <label class="field">Article<input type="text" class="n" maxlength="80" value="${esc(x.name)}"></label>
      <div class="row"><span style="flex:1;font-weight:700">Quantité</span>
        <div class="stepper"><button type="button" data-n="-1">−</button><b class="qv"></b><button type="button" data-n="1">+</button></div></div>
      <div class="row"><label class="field" style="flex:1">Quantité exacte<input type="text" inputmode="decimal" class="q" value="${qty != null ? fmtNum(qty) : ''}" placeholder="vide = sans quantité"></label>
        <label class="field" style="flex:1">Unité<input type="text" class="u" maxlength="16" value="${esc(x.unit || '')}" placeholder="g, ml, pièce…"></label></div>
      <label class="field">Rayon<select class="sh">${[...M.data.shelves.map((s) => s[0]), 'Divers'].filter((v, i, a) => a.indexOf(v) === i).map((s) => `<option ${s === x.shelf ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
      <label class="field">Précision<input type="text" class="no" maxlength="120" value="${esc(x.note || '')}" placeholder="Marque, bio, en promo…"></label>
      <div class="where stack"></div></div>`);
    const q = (s) => body.querySelector(s);
    const paintWhere = () => {
      const chip = (kind, id, on, label, c) => `<button type="button" class="chip ${on ? 'on' : ''}" aria-pressed="${on}" data-${kind}="${id ?? ''}" ${c ? `style="--c:${esc(c)}"` : ''}>${esc(label)}</button>`;
      q('.where').innerHTML = `${hasStores(lists().find((l) => l.id === listId)) ? `<div><div class="f-title">Magasin</div><div class="chips">${stores().map((s) => chip('st', s.id, s.id === storeId, `${s.emoji} ${s.name}`, s.color)).join('')}${chip('st', null, storeId == null, '📍 N\'importe où')}</div></div>` : ''}
        ${lists().length > 1 ? `<div><div class="f-title">Liste</div><div class="chips">${lists().map((l) => chip('li', l.id, l.id === listId, `${l.emoji} ${l.name}`)).join('')}</div></div>` : ''}`;
    };
    paintWhere();
    q('.where').addEventListener('click', (ev) => {
      const b = ev.target.closest('.chip'); if (!b) return;
      if ('st' in b.dataset) storeId = b.dataset.st ? Number(b.dataset.st) : null; else listId = Number(b.dataset.li);
      paintWhere();
    });
    const paintQ = () => { q('.qv').textContent = qty != null ? fmtQty(qty, q('.u').value || null) : '—'; };
    paintQ();
    body.querySelectorAll('[data-n]').forEach((b) => b.addEventListener('click', () => {
      const st = stepOf(qty || 0, q('.u').value);
      qty = Math.max(0, Math.round(((qty || 0) + Number(b.dataset.n) * st) * 100) / 100);
      q('.q').value = fmtNum(qty); paintQ();
    }));
    q('.q').addEventListener('input', () => { const v = Number(q('.q').value.replace(',', '.')); qty = q('.q').value.trim() === '' ? null : (Number.isFinite(v) ? v : qty); paintQ(); });
    q('.u').addEventListener('input', paintQ);
    const r = await modal({ title: `${x.emoji || '🛒'} ${x.name}`, body, actions: [
      { label: '🗑️ Retirer', cls: 'danger left', onClick: async () => { await call('DELETE', `/shopping/${x.id}`); return 'del'; } },
      { label: 'Enregistrer', cls: 'primary', onClick: async () => {
        await call('PUT', `/shopping/${x.id}`, { name: q('.n').value, qty, unit: q('.u').value || null, shelf: q('.sh').value, note: q('.no').value,
          ...(listId !== x.list_id ? { list_id: listId } : {}), ...(storeId !== x.store_id ? { store_id: storeId } : {}) });
      } }] });
    if (r) await loadState();
  }

  /** Changer un article de magasin : un appui, c'est fait (et retenu pour la prochaine fois). */
  async function sheetStoreOf(x) {
    if (!x) return;
    const body = el(`<div class="stack"><div class="st-pick">${[...stores(), { id: null, emoji: '📍', name: 'N\'importe où' }].map((s) => `<button type="button" class="${s.id === (x.store_id ?? null) ? 'on' : ''}" aria-pressed="${s.id === (x.store_id ?? null)}" data-s="${s.id ?? ''}" style="--c:${esc(s.color || 'var(--muted)')}">
      <span>${esc(s.emoji)}</span>${esc(s.name)}</button>`).join('')}</div>
      <div class="small muted">L'appli retient ce choix : la prochaine fois, « ${esc(x.name)} » ira directement là.</div></div>`);
    body.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-s]'); if (!b) return;
      const to = b.dataset.s ? Number(b.dataset.s) : null;
      try {
        if (to !== (x.store_id ?? null)) {
          await call('PUT', `/shopping/${x.id}`, { store_id: to });
          toast(`${x.name} → ${storeById(to)?.name || 'n\'importe où'}`);
        }
        body.closest('.modal-back').querySelector('[data-close]').click();
      } catch (e) { toast(e.message, true); }
    });
    await modal({ title: `Où acheter ${x.emoji || ''} ${x.name} ?`, body });
    await loadState();
  }

  /** Créer, renommer, régler ou supprimer une liste */
  async function sheetList(l = null) {
    const emo = emojiField(l?.emoji || '📝', el(`<input type="text" class="ln-in" data-enter maxlength="40" aria-label="Nom de la liste" value="${esc(l?.name || '')}" placeholder="Anniversaire Eline, Pharmacie…">`));
    const body = el(`<div class="stack"><div class="slot-emo"></div>
      <label class="check"><input type="checkbox" class="bs" ${l && !l.by_store ? '' : 'checked'}> 🏬 Répartir par magasin</label>
      <div class="small muted" style="margin-top:-6px">Décoché : une liste toute simple, pour la pharmacie, les cadeaux, le bricolage…</div></div>`);
    body.querySelector('.slot-emo').replaceWith(emo.node);
    const left = l ? listItems(l).length : 0;
    const r = await modal({ title: l ? 'Régler la liste' : 'Nouvelle liste', body, actions: [
      ...(l && lists().length > 1 ? [{ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
        if (left && !(await confirmBox(`Supprimer « ${l.name} » et ses ${left} article${left > 1 ? 's' : ''} ?`))) return false;
        await call('DELETE', `/shopping/lists/${l.id}`);
        return 'del';
      } }] : []),
      { label: l ? 'Enregistrer' : 'Créer la liste', cls: 'primary', onClick: async () => {
        const name = body.querySelector('.ln-in').value.trim();
        if (!name) throw new Error('Donne un nom à la liste');
        return call(l ? 'PUT' : 'POST', `/shopping/lists${l ? `/${l.id}` : ''}`, { name, emoji: emo.value(), by_store: body.querySelector('.bs').checked });
      } }] });
    if (!r) return;
    if (r === 'del') { showList(null); toast('Liste supprimée'); } else if (!l) { showList(r.id); showStore(null); }
    await loadState();
  }

  /** Mes magasins, et les rayons qu'on y achète d'habitude */
  async function sheetStores() {
    const body = el('<div class="stack"></div>');
    const paint = () => {
      body.innerHTML = `<div class="small muted">Chaque article va tout seul dans le magasin de son rayon, ou dans le dernier que tu as choisi pour lui.</div>
        ${stores().map((s) => `<button type="button" class="st-line" data-e="${s.id}" style="--c:${esc(s.color)}"><span class="pe">${esc(s.emoji)}</span>
          <span class="mt"><b>${esc(s.name)}</b><small class="muted">${esc(s.shelves.join(', ') || 'Aucun rayon attitré')}</small></span><span aria-hidden="true">✏️</span></button>`).join('')}
        <button type="button" class="btn" data-e="">＋ Ajouter un magasin</button>`;
    };
    paint();
    body.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-e]'); if (!b) return;
      if (await sheetStore(storeById(Number(b.dataset.e)))) { await loadState().catch((e) => toast(e.message, true)); paint(); }
    });
    await modal({ title: '🏬 Mes magasins', body });
    draw();
  }
  async function sheetStore(s = null) {
    const emo = emojiField(s?.emoji || '🏬', el(`<input type="text" class="ln-in" data-enter maxlength="40" aria-label="Nom du magasin" value="${esc(s?.name || '')}" placeholder="Biocoop, Boulangerie…">`));
    let color = s?.color || STORE_COLORS.find((c) => !stores().some((x) => x.color === c)) || STORE_COLORS[0];
    const mine = new Set(s?.shelves || []);
    const body = el('<div class="stack"><div class="slot-emo"></div><div><div class="f-title">Couleur</div><div class="chips cols"></div></div><div><div class="f-title">Rayons achetés ici</div><div class="chips shv"></div></div></div>');
    body.querySelector('.slot-emo').replaceWith(emo.node);
    const paint = () => {
      body.querySelector('.cols').innerHTML = STORE_COLORS.map((c, i) => `<button type="button" class="col-dot ${c === color ? 'on' : ''}" style="--c:${c}" data-c="${c}" aria-label="Couleur ${i + 1}" aria-pressed="${c === color}"></button>`).join('');
      body.querySelector('.shv').innerHTML = M.data.shelves.map(([n, e]) => {
        const other = !mine.has(n) && stores().find((x) => x.id !== s?.id && x.shelves.includes(n));
        return `<button type="button" class="chip ${mine.has(n) ? 'on' : ''}" aria-pressed="${mine.has(n)}" style="--c:${color}" data-sh="${esc(n)}">${e} ${esc(n)}${other ? ` <small class="muted">${esc(other.emoji)}</small>` : ''}</button>`;
      }).join('');
    };
    paint();
    body.addEventListener('click', (ev) => {
      const c = ev.target.closest('[data-c]'); const h = ev.target.closest('[data-sh]');
      if (c) color = c.dataset.c; else if (h) { const n = h.dataset.sh; if (!mine.delete(n)) mine.add(n); } else return;
      paint();
    });
    return modal({ title: s ? s.name : 'Nouveau magasin', body, actions: [
      ...(s ? [{ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
        if (!(await confirmBox(`Supprimer « ${s.name} » ? Ses articles restent dans tes listes.`))) return false;
        await call('DELETE', `/stores/${s.id}`);
      } }] : []),
      { label: s ? 'Enregistrer' : 'Ajouter', cls: 'primary', onClick: async () => {
        const name = body.querySelector('.ln-in').value.trim();
        if (!name) throw new Error('Donne un nom au magasin');
        await call(s ? 'PUT' : 'POST', `/stores${s ? `/${s.id}` : ''}`, { name, emoji: emo.value(), color, shelves: [...mine] });
      } }] });
  }

  async function sheetPantryItem(x) {
    if (!x) return;
    let loc = x.location;
    const body = el(`<div class="stack">
      <div class="row"><label class="field" style="flex:1">Quantité<input type="text" inputmode="decimal" class="q" value="${x.qty != null ? fmtNum(x.qty) : ''}" placeholder="vide = « on en a »"></label>
        <label class="field" style="flex:1">Unité<input type="text" class="u" maxlength="16" value="${esc(x.unit || '')}"></label></div>
      <div class="chips">${Object.entries(LOCS).map(([k, [e, l]]) => `<button type="button" class="chip ${k === loc ? 'on' : ''}" data-l="${k}">${e} ${l}</button>`).join('')}</div>
      <label class="field">À consommer avant le<input type="date" class="d" value="${esc(x.expires_on || '')}"></label></div>`);
    body.addEventListener('click', (ev) => { const b = ev.target.closest('[data-l]'); if (!b) return; loc = b.dataset.l; body.querySelectorAll('[data-l]').forEach((c) => c.classList.toggle('on', c === b)); });
    const q = (s) => body.querySelector(s);
    const r = await modal({ title: `${x.emoji || '📦'} ${x.name}`, body, actions: [
      { label: '✓ Terminé', cls: 'danger left', onClick: async () => { await call('DELETE', `/pantry/${x.id}`); } },
      { label: '🛒 À racheter', onClick: async () => { await call('POST', '/shopping', { name: x.name, food_id: x.food_id, list_id: curList().id }); toast(`Ajouté à « ${curList().name} »`); return false; } },
      { label: 'Enregistrer', cls: 'primary', onClick: async () => {
        const v = q('.q').value.trim();
        await call('PUT', `/pantry/${x.id}`, { qty: v === '' ? null : v, unit: q('.u').value || null, location: loc, expires_on: q('.d').value || null });
      } }] });
    if (r) await loadState();
  }

  /** Catalogue des plats : favoris, modifier, masquer */
  async function sheetCatalog() {
    let q = ''; let tag = '';
    const body = el(`<div class="stack"><input type="search" class="pq" placeholder="🔍 Rechercher (nom, ingrédient, collection)">
      <div class="f-row">${tagChips()}</div><button type="button" class="btn" data-new>＋ Nouveau plat</button><div class="small muted cat-count"></div><div class="pick-list"></div></div>`);
    const paintList = () => {
      const qn = norm(q);
      const list = dishes().filter((d) => !tag || (d.tags || []).includes(tag))
        .map((d) => ({ d, t: d.name || entryTitle({ kind: 'dish', dish_id: d.id, protein_id: d.protein_id, starch_id: d.starch_id, veg_ids: d.veg_ids }) }))
        .filter(({ d, t }) => !qn || norm(`${t} ${dishText(d)}`).includes(qn)).sort((a, b) => (b.d.favorite - a.d.favorite) || a.t.localeCompare(b.t, 'fr'));
      body.querySelector('.cat-count').textContent = `${list.length} plat${list.length > 1 ? 's' : ''}`;
      body.querySelector('.pick-list').innerHTML = list.map(({ d, t }) => `<div class="pick-row"><button type="button" class="icon-btn" data-fav="${d.id}">${d.favorite ? '⭐' : '☆'}</button>
        <button type="button" class="cat-main" data-edit="${d.id}"><span class="pe">${esc(d.name ? d.emoji : food(d.protein_id)?.emoji || d.emoji)}</span>
        <span style="flex:1;min-width:0;text-align:left"><b>${esc(t)}</b><span class="small muted"> · ${d.minutes} min${d.effort === 1 ? ' · 👌' : ''}${d.healthy ? ' · 🥗' : ''}${d.months ? ' · 🍂' : ''}</span></span><span class="muted">›</span></button></div>`).join('');
    };
    paintList();
    body.querySelector('.pq').addEventListener('input', (ev) => { q = ev.target.value; paintList(); });
    body.addEventListener('click', async (ev) => {
      const tg = ev.target.closest('[data-tag]');
      if (tg) { tag = toggleTagChip(body, tg, tag); paintList(); return; }
      const f = ev.target.closest('[data-fav]');
      if (f) { await toggleFavDish(Number(f.dataset.fav)); paintList(); return; }
      const e = ev.target.closest('[data-edit]');
      if (e) { if (await sheetDish(dish(e.dataset.edit))) paintList(); return; }
      if (ev.target.closest('[data-new]')) { if (await sheetDish()) paintList(); }
    });
    await modal({ title: '📚 Plats', body, actions: [] });
    M.ideas = null; draw();
  }

  /** Créer / modifier un plat */
  async function sheetDish(d = null) {
    const cur = d ? structuredClone(d) : { name: '', emoji: '🍽️', minutes: 30, effort: 1, healthy: false, flex: false, protein_id: null, starch_id: null, veg_ids: [], extras: [], months: null, tags: M.filters.tag ? [M.filters.tag] : [] };
    const e = { kind: 'dish', protein_id: cur.protein_id, starch_id: cur.starch_id, veg_ids: [...cur.veg_ids] };
    let emo = cur.emoji; let effort = cur.effort; let months = cur.months ? [...cur.months] : []; let tags = [...(cur.tags || [])];
    const extras = cur.extras.map(([id, qn]) => [id, qn]);
    const body = el('<div class="stack dish-form"></div>');
    const paint = () => {
      body.innerHTML = `
        <div class="row"><button type="button" class="emoji-btn" data-x="emoji">${esc(emo)}</button>
          <label class="field" style="flex:1">Nom<input type="text" class="dn" maxlength="80" value="${esc(cur.name || '')}" placeholder="vide = assiette composée"></label></div>
        <div class="emoji-slot"></div>
        <label class="field">Composition par défaut (appui court = changer · long = choisir)</label>
        ${chipsHTML(e)}
        <label class="field">Autres ingrédients (pour la liste de courses, par personne)</label>
        <div class="extras">${extras.map(([id, qn], i) => { const f = food(id); return f ? `<span class="comp">${esc(f.emoji)} ${esc(f.name)} <input type="text" inputmode="decimal" data-ex="${i}" value="${qn != null ? fmtNum(qn) : ''}" class="exq"> ${esc(f.unit)} <button type="button" data-exdel="${i}" class="x">✕</button></span>` : ''; }).join('')}
          <button type="button" class="comp add" data-x="extra">＋ ingrédient</button></div>
        <div class="row"><label class="field" style="width:120px">Minutes<input type="number" class="dm" min="1" max="600" value="${cur.minutes}"></label>
          <div class="field" style="flex:1">Difficulté<div class="chips">${[[1, '👌 Facile'], [2, '🙂 Normal'], [3, '👨‍🍳 Défi']].map(([v, l]) => `<button type="button" class="chip ${effort === v ? 'on' : ''}" data-x="effort" data-v="${v}">${l}</button>`).join('')}</div></div></div>
        <label class="check"><input type="checkbox" class="dh" ${cur.healthy ? 'checked' : ''}> 🥗 Healthy</label>
        <label class="check"><input type="checkbox" class="df" ${cur.flex ? 'checked' : ''}> 🔁 Marche avec n'importe quelle protéine</label>
        <label class="field">Envie de… (collections)</label>
        <div class="chips tags">${colls().map((c) => `<button type="button" class="chip ${tags.includes(c.key) ? 'on' : ''}" data-x="tag" data-v="${c.key}">${c.e} ${esc(c.n)}</button>`).join('')}</div>
        <label class="field">Saison du plat (aucun = toute l'année)</label>
        <div class="chips months">${MONTHS.map((n, i) => `<button type="button" class="chip ${months.includes(i + 1) ? 'on' : ''}" data-x="month" data-v="${i + 1}">${n.slice(0, 4)}</button>`).join('')}</div>
        <label class="field">Notes / recette<textarea class="dno" maxlength="2000" placeholder="Astuces, lien vers la recette…">${esc(cur.notes || '')}</textarea></label>`;
    };
    const keep = () => {
      cur.name = body.querySelector('.dn').value; cur.minutes = Number(body.querySelector('.dm').value) || 30;
      cur.healthy = body.querySelector('.dh').checked; cur.flex = body.querySelector('.df').checked; cur.notes = body.querySelector('.dno').value;
      body.querySelectorAll('[data-ex]').forEach((inp) => { extras[Number(inp.dataset.ex)][1] = Number(inp.value.replace(',', '.')) || null; });
    };
    paint();
    bindPress(body, async (t, long) => { keep(); if (await pressChip(e, t, long)) paint(); });
    body.addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-x],[data-exdel]'); if (!b) return;
      keep();
      if (b.dataset.exdel != null) { extras.splice(Number(b.dataset.exdel), 1); paint(); return; }
      const x = b.dataset.x;
      if (x === 'effort') effort = Number(b.dataset.v);
      else if (x === 'month') { const v = Number(b.dataset.v); months = months.includes(v) ? months.filter((y) => y !== v) : [...months, v]; }
      else if (x === 'tag') { const v = b.dataset.v; tags = tags.includes(v) ? tags.filter((y) => y !== v) : [...tags, v]; }
      else if (x === 'emoji') {
        const slot = body.querySelector('.emoji-slot');
        slot.innerHTML = `<div class="emoji-grid">${['🍽️', '🍝', '🍕', '🥧', '🍲', '🍛', '🥗', '🍳', '🥘', '🌮', '🌯', '🍔', '🍗', '🐟', '🍣', '🥣', '🧀', '🥞', '🍚', '🍜', '🥪', '🌭', '🔥', ...EMOJIS.slice(0, 12)].map((c) => `<button type="button" data-pe="${c}">${c}</button>`).join('')}</div>`;
        slot.onclick = (e2) => { const p = e2.target.closest('[data-pe]'); if (p) { emo = p.dataset.pe; keep(); paint(); } };
        return;
      } else if (x === 'extra') {
        const f = await pickAnyFood();
        if (f) extras.push([f.id, f.portion]);
      }
      paint();
    });
    const actions = [];
    if (d) actions.push({ label: '🙈 Masquer', cls: 'danger left', onClick: async () => {
      if (!(await confirmBox('Ne plus proposer ce plat ?', 'Masquer'))) return false;
      await call('DELETE', `/dishes/${d.id}`); await loadState();
    } });
    actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
      keep();
      const payload = { name: cur.name.trim() || null, emoji: emo, minutes: cur.minutes, effort, healthy: cur.healthy, flex: cur.flex,
        protein_id: e.protein_id, starch_id: e.starch_id, veg_ids: e.veg_ids, extras, months, notes: cur.notes, tags };
      if (d) await call('PUT', `/dishes/${d.id}`, payload); else await call('POST', '/dishes', payload);
      await loadState();
    } });
    const r = await modal({ title: d ? 'Modifier le plat' : '＋ Mon plat', body, actions });
    M.ideas = null;
    return r;
  }

  /** N'importe quel aliment (ingrédients d'un plat) */
  async function pickAnyFood() {
    let q = ''; let res = null;
    const body = el('<div class="stack"><input type="search" class="pq" placeholder="🔍 Rechercher (crème, fromage râpé…)"><div class="pick-grid"></div></div>');
    const paintList = () => {
      const qn = norm(q);
      body.querySelector('.pick-grid').innerHTML = foods().filter((f) => !qn || norm(f.name).includes(qn)).slice(0, 80)
        .map((f) => `<button type="button" class="pf" data-id="${f.id}"><span class="pfe">${esc(f.emoji)}</span><span class="pfn">${esc(f.name)}</span></button>`).join('');
    };
    paintList();
    body.querySelector('.pq').addEventListener('input', (ev) => { q = ev.target.value; paintList(); });
    body.addEventListener('click', (ev) => { const r = ev.target.closest('.pf'); if (!r) return; res = food(r.dataset.id); body.closest('.modal-back').querySelector('[data-close]').click(); });
    await modal({ title: 'Ajouter un ingrédient', body, actions: [] });
    return res;
  }

  /** Aliments : favoris, saisons, rayons */
  async function sheetFoods() {
    let q = ''; let cat = 'legume';
    const body = el(`<div class="stack"><input type="search" class="pq" placeholder="🔍 Rechercher">
      <div class="chips">${Object.entries(CATS).map(([k, l]) => `<button type="button" class="chip ${k === cat ? 'on' : ''}" data-c="${k}">${l}</button>`).join('')}</div>
      <button type="button" class="btn" data-new>＋ Nouvel aliment</button><div class="pick-list"></div></div>`);
    const paintList = () => {
      const qn = norm(q);
      const m = month();
      body.querySelector('.pick-list').innerHTML = foods().filter((f) => (qn ? norm(f.name).includes(qn) : f.cat === cat))
        .map((f) => `<div class="pick-row"><button type="button" class="icon-btn" data-fav="${f.id}">${f.favorite ? '⭐' : '☆'}</button>
        <button type="button" class="cat-main" data-edit="${f.id}"><span class="pe">${esc(f.emoji)}</span><span style="flex:1;text-align:left"><b>${esc(f.name)}</b>
        <span class="small muted"> · ${f.months ? `${inSeason(f, m) ? '🌱 de saison' : '⏳ hors saison'} (${seasonLabel(f.months)})` : 'toute l\'année'}</span></span><span class="muted">›</span></button></div>`).join('') || '<div class="empty small">Rien</div>';
    };
    paintList();
    body.querySelector('.pq').addEventListener('input', (ev) => { q = ev.target.value; paintList(); });
    body.addEventListener('click', async (ev) => {
      const c = ev.target.closest('[data-c]');
      if (c) { cat = c.dataset.c; body.querySelectorAll('[data-c]').forEach((x) => x.classList.toggle('on', x === c)); paintList(); return; }
      const f = ev.target.closest('[data-fav]');
      if (f) { const x = food(f.dataset.fav); Object.assign(x, await call('PUT', `/foods/${x.id}`, { favorite: !x.favorite })); saveCache(); paintList(); return; }
      const e = ev.target.closest('[data-edit]');
      if (e) { if (await sheetFood(food(e.dataset.edit))) paintList(); return; }
      if (ev.target.closest('[data-new]')) { if (await sheetFood(null, { cat })) paintList(); }
    });
    await modal({ title: '🥕 Aliments', body, actions: [] });
    M.ideas = null; draw();
  }

  async function sheetFood(f = null, preset = {}) {
    const cur = f ? structuredClone(f) : { name: preset.name || '', emoji: '🍽️', cat: preset.cat || 'legume', sub: preset.cat === 'proteine' ? 'viande' : null, months: null, portion: 100, unit: 'g', shelf: preset.cat === 'proteine' ? 'Boucherie & volaille' : 'Fruits & légumes', favorite: false };
    let months = cur.months ? [...cur.months] : [];
    const body = el(`<div class="stack">
      <div class="row"><label class="field" style="width:80px">Emoji<input type="text" class="fe" maxlength="8" value="${esc(cur.emoji)}" style="font-size:1.4rem;text-align:center"></label>
        <label class="field" style="flex:1">Nom<input type="text" class="fn" maxlength="60" value="${esc(cur.name)}"></label></div>
      <div class="row"><label class="field" style="flex:1">Catégorie<select class="fc">${Object.entries(CATS).map(([k, l]) => `<option value="${k}" ${k === cur.cat ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="field" style="flex:1">Type de protéine<select class="fs"><option value="">—</option>${PROT.slice(0, 6).filter(([k]) => k !== 'legumineuse').map(([k, e, l]) => `<option value="${k}" ${k === cur.sub ? 'selected' : ''}>${e} ${l}</option>`).join('')}</select></label></div>
      <div class="row"><label class="field" style="flex:1">Portion / pers.<input type="text" inputmode="decimal" class="fp" value="${cur.portion != null ? fmtNum(cur.portion) : ''}"></label>
        <label class="field" style="flex:1">Unité<input type="text" class="fu" maxlength="16" value="${esc(cur.unit)}"></label></div>
      <label class="field">Rayon<select class="fr">${[...M.data.shelves.map((s) => s[0])].map((s) => `<option ${s === cur.shelf ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select></label>
      <label class="field">Saison (aucun mois = toute l'année)</label>
      <div class="chips months">${MONTHS.map((n, i) => `<button type="button" class="chip ${months.includes(i + 1) ? 'on' : ''}" data-m="${i + 1}">${n.slice(0, 4)}</button>`).join('')}</div></div>`);
    body.addEventListener('click', (ev) => { const b = ev.target.closest('[data-m]'); if (!b) return; const v = Number(b.dataset.m); months = months.includes(v) ? months.filter((x) => x !== v) : [...months, v]; b.classList.toggle('on'); });
    const v = (s) => body.querySelector(s).value;
    let saved = null;
    const actions = [];
    if (f) actions.push({ label: '🙈 Masquer', cls: 'danger left', onClick: async () => { await call('DELETE', `/foods/${f.id}`); await loadState(); } });
    actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
      const ms = months.sort((a, b) => a - b);
      // saison « oct → mars » : on la garde dans l'ordre du calendrier, c'est l'ensemble des mois qui compte
      const payload = { name: v('.fn'), emoji: v('.fe'), cat: v('.fc'), sub: v('.fs') || null, months: ms, portion: v('.fp'), unit: v('.fu'), shelf: v('.fr') };
      saved = f ? await call('PUT', `/foods/${f.id}`, payload) : await call('POST', '/foods', payload);
      await loadState();
    } });
    await modal({ title: f ? `${f.emoji} ${f.name}` : 'Nouvel aliment', body, actions });
    return saved;
  }
}
