// 🥗 Ajout d'un aliment : recherche, récents, favoris, code-barres, saisie rapide, création
import { api, el, esc, modal, toast, confirmBox } from '../core.js';
import { scanBarcode } from './nutrition-scan.js';

export const MEALS = [
  { id: 'matin', icon: '🥐', label: 'Petit-déjeuner' },
  { id: 'midi', icon: '🍽️', label: 'Déjeuner' },
  { id: 'soir', icon: '🌙', label: 'Dîner' },
  { id: 'collation', icon: '🍎', label: 'Collations' },
];
export const mealNow = (h = new Date().getHours()) => (h < 10 ? 'matin' : h < 15 ? 'midi' : h < 18 ? 'collation' : 'soir');
export const fmt = (n, d = 0) => (n == null ? '–' : Number(n).toLocaleString('fr-FR', { maximumFractionDigits: d }));
const num = (v) => Number(String(v).replace(',', '.'));

/**
 * Ouvre la fenêtre d'ajout. onChange(state) est appelé après chaque ajout (la fenêtre reste ouverte).
 * @param {{day:string, meal?:string, scan?:boolean, onChange?:Function}} o
 */
export function openAdd({ day, meal = mealNow(), scan = false, onChange = () => {} }) {
  const body = el(`<div class="nut-add">
    <div class="chips nut-meal-pick">${MEALS.map((m) => `<button class="chip ${m.id === meal ? 'on' : ''}" data-meal="${m.id}"><span class="av">${m.icon}</span>${m.label}</button>`).join('')}</div>
    <div data-pane="list" class="stack">
      <div class="nut-searchbar">
        <input type="search" placeholder="Chercher un aliment…" autocomplete="off" enterkeyhint="search" data-q>
        <button class="btn primary" data-scan aria-label="Scanner un code-barres">📷 Scanner</button>
      </div>
      <div class="chips" data-tabs>
        <button class="chip day on" data-tab="recent">🕘 Récents</button>
        <button class="chip day" data-tab="favorites">⭐ Favoris</button>
        <button class="chip day" data-tab="mine">🏠 Ajoutés</button>
      </div>
      <div class="nut-results" data-results></div>
      <div class="row nut-extra">
        <button class="btn small" data-online>🌍 Chercher les marques en ligne</button>
        <button class="btn small" data-quick>⚡ Calories rapides</button>
        <button class="btn small" data-create>➕ Créer un aliment</button>
      </div>
    </div>
    <div data-pane="detail" class="stack hidden"></div>
  </div>`);

  const q = body.querySelector('[data-q]');
  const results = body.querySelector('[data-results]');
  const list = body.querySelector('[data-pane="list"]');
  const detail = body.querySelector('[data-pane="detail"]');
  let tab = 'recent';
  let lists = { recent: [], favorites: [], mine: [] };
  let found = null;       // résultats d'une recherche, sinon null
  let timer = null;
  let seq = 0;

  const showList = () => { detail.classList.add('hidden'); list.classList.remove('hidden'); };
  const showDetail = (node) => { detail.innerHTML = ''; detail.appendChild(node); list.classList.add('hidden'); detail.classList.remove('hidden'); };

  function foodRow(f) {
    const grams = f.last_grams || f.portion_g || 100;
    const row = el(`<div class="nut-food">
      <button class="nut-food-main">
        <span class="emo">${esc(f.emoji)}</span>
        <span class="txt"><b>${esc(f.name)}</b><span class="muted small">${f.brand ? `${esc(f.brand)} · ` : ''}${fmt(f.kcal)} kcal / 100 g${f.nutriscore ? ` <i class="nut-score s-${f.nutriscore}">${f.nutriscore.toUpperCase()}</i>` : ''}</span></span>
      </button>
      ${f.id ? `<button class="nut-plus" title="Ajouter ${fmt(grams)} g" aria-label="Ajouter ${fmt(grams)} g">＋<small>${fmt(grams)} g</small></button>` : ''}
    </div>`);
    row.querySelector('.nut-food-main').onclick = () => pick(f);
    row.querySelector('.nut-plus')?.addEventListener('click', () => add(f, grams));
    return row;
  }

  function renderList() {
    const items = found || lists[tab];
    results.innerHTML = '';
    body.querySelector('[data-tabs]').classList.toggle('hidden', !!found);
    if (!items.length) {
      const msg = found ? 'Aucun résultat. Essayez la recherche en ligne ou créez l\'aliment.'
        : { recent: 'Vos aliments habituels apparaîtront ici.', favorites: 'Touchez ☆ sur la fiche d\'un aliment pour le garder ici.', mine: 'Vos aliments créés et produits scannés apparaîtront ici.' }[tab];
      results.innerHTML = `<div class="empty small">${msg}</div>`;
      return;
    }
    items.forEach((f) => results.appendChild(foodRow(f)));
  }

  async function loadLists() {
    lists = await api('GET', `/nutrition/foods?meal=${meal}`);
    renderList();
  }

  async function search() {
    const text = q.value.trim();
    const mine = ++seq;
    if (!text) { found = null; renderList(); return; }
    try {
      const r = await api('GET', `/nutrition/foods?q=${encodeURIComponent(text)}`);
      if (mine === seq) { found = r.results; renderList(); }
    } catch (e) { toast(e.message, true); }
  }

  async function add(food, grams) {
    try {
      let id = food.id;
      if (!id) id = (await api('POST', '/nutrition/foods', food)).id;   // produit trouvé en ligne : on le mémorise
      const state = await api('POST', '/nutrition/entries', { day, meal, food_id: id, grams });
      toast(`✅ ${food.name.slice(0, 40)} ajouté`);
      onChange(state);
      showList();
      q.value = ''; found = null; seq++;
      loadLists();
    } catch (e) { toast(e.message, true); }
  }

  function pick(f) {
    const start = f.last_grams || f.portion_g || 100;
    const chips = [];
    if (f.portion_g) [0.5, 1, 2].forEach((n) => chips.push([f.portion_g * n, `${n === 0.5 ? '½' : `${n} ×`} ${f.portion_label || 'portion'}`]));
    [30, 50, 100, 150, 200, 250].forEach((g) => chips.push([g, `${g} g`]));
    const node = el(`<div class="stack">
      <div class="row nut-detail-head">
        <button class="btn small ghost" data-back>‹ Retour</button><span class="spacer"></span>
        ${f.id && f.source !== 'ciqual' ? '<button class="btn small danger" data-del>🗑️</button>' : ''}
        ${f.id ? `<button class="icon-btn nut-star" data-fav aria-label="Favori">${f.favorite ? '⭐' : '☆'}</button>` : ''}
      </div>
      <div class="nut-detail-name"><span class="emo">${esc(f.emoji)}</span><div><b>${esc(f.name)}</b><div class="muted small">${f.brand ? `${esc(f.brand)} · ` : ''}${{ ciqual: 'Table Ciqual (Anses)', off: 'Open Food Facts', perso: 'Ajouté par vous' }[f.source] || ''}</div></div></div>
      <label class="field">Quantité (g ou ml)<input type="number" inputmode="decimal" min="1" max="5000" step="1" value="${Math.round(start)}" data-g></label>
      <div class="chips">${chips.map(([g, l]) => `<button class="chip day" data-v="${g}">${esc(l)}</button>`).join('')}</div>
      <div class="nut-preview" data-preview></div>
      <button class="btn primary nut-wide" data-add>Ajouter à ce repas</button>
    </div>`);
    const g = node.querySelector('[data-g]');
    const upd = () => {
      const r = (num(g.value) || 0) / 100;
      const v = (k) => (f[k] == null ? '–' : `${fmt(f[k] * r, 1)} g`);
      node.querySelector('[data-preview]').innerHTML = `<div class="big"><b>${fmt(f.kcal * r)}</b> kcal</div>
        <div><span>Protéines</span><b>${v('protein')}</b></div><div><span>Glucides</span><b>${v('carbs')}</b></div>
        <div><span>Lipides</span><b>${v('fat')}</b></div><div><span>Fibres</span><b>${v('fiber')}</b></div>`;
    };
    g.oninput = upd;
    node.querySelectorAll('[data-v]').forEach((b) => { b.onclick = () => { g.value = Math.round(num(b.dataset.v)); upd(); }; });
    node.querySelector('[data-back]').onclick = showList;
    node.querySelector('[data-add]').onclick = () => (num(g.value) > 0 ? add(f, num(g.value)) : toast('Indiquez une quantité', true));
    node.querySelector('[data-fav]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      f.favorite = f.favorite ? null : 1;
      await api('PUT', `/nutrition/foods/${f.id}/favorite`, { on: !!f.favorite });
      btn.textContent = f.favorite ? '⭐' : '☆';
      loadLists();
    });
    node.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!(await confirmBox(`Retirer « ${f.name} » de la base ? Les journées déjà notées ne changent pas.`))) return;
      await api('DELETE', `/nutrition/foods/${f.id}`);
      showList(); q.value = ''; found = null; loadLists();
    });
    showDetail(node);
    upd();
  }

  function quick() {
    const node = el(`<div class="stack">
      <div class="row"><button class="btn small ghost" data-back>‹ Retour</button></div>
      <p class="muted small" style="margin:0">Restaurant, cantine, plat maison : notez simplement une estimation.</p>
      <label class="field">Quoi ?<input type="text" maxlength="120" placeholder="ex. Menu du midi à la cantine" data-name></label>
      <label class="field">Calories (kcal)<input type="number" inputmode="numeric" min="0" max="5000" data-kcal></label>
      <div class="chips">${[['Léger', 400], ['Repas normal', 700], ['Copieux', 1000], ['Festin', 1400]].map(([l, v]) => `<button class="chip day" data-v="${v}">${l} · ${v}</button>`).join('')}</div>
      <div class="grid nut-3">
        <label class="field">Protéines (g)<input type="number" inputmode="decimal" min="0" data-protein></label>
        <label class="field">Glucides (g)<input type="number" inputmode="decimal" min="0" data-carbs></label>
        <label class="field">Lipides (g)<input type="number" inputmode="decimal" min="0" data-fat></label></div>
      <button class="btn primary nut-wide" data-add>Ajouter à ce repas</button>
    </div>`);
    const v = (k) => node.querySelector(`[data-${k}]`).value;
    node.querySelectorAll('[data-v]').forEach((b) => { b.onclick = () => { node.querySelector('[data-kcal]').value = b.dataset.v; }; });
    node.querySelector('[data-back]').onclick = showList;
    node.querySelector('[data-add]').onclick = async () => {
      try {
        const state = await api('POST', '/nutrition/entries', { day, meal, name: v('name'), kcal: v('kcal'), protein: v('protein'), carbs: v('carbs'), fat: v('fat') });
        toast('✅ Ajouté'); onChange(state); showList();
      } catch (e) { toast(e.message, true); }
    };
    showDetail(node);
  }

  function create(preset = {}) {
    const field = (k, label, extra = '') => `<label class="field">${label}<input type="number" inputmode="decimal" min="0" step="0.1" data-f="${k}" ${extra}></label>`;
    const node = el(`<div class="stack">
      <div class="row"><button class="btn small ghost" data-back>‹ Retour</button></div>
      ${preset.code ? `<p class="muted small" style="margin:0">Code ${esc(preset.code)} : produit inconnu ou incomplet. Recopiez l'étiquette, il sera reconnu au prochain scan.</p>` : ''}
      <label class="field">Nom<input type="text" maxlength="120" data-f="name" value="${esc(preset.name || '')}"></label>
      <label class="field">Marque (facultatif)<input type="text" maxlength="60" data-f="brand"></label>
      <b class="small">Valeurs pour 100 g (ou 100 ml)</b>
      <div class="grid nut-3">${field('kcal', 'kcal')}${field('protein', 'Protéines')}${field('carbs', 'Glucides')}${field('fat', 'Lipides')}${field('sugars', 'dont sucres')}${field('satfat', 'dont saturés')}${field('fiber', 'Fibres')}${field('salt', 'Sel')}${field('portion_g', 'Portion (g)')}</div>
      <button class="btn primary nut-wide" data-save>Enregistrer et choisir la quantité</button>
    </div>`);
    node.querySelector('[data-back]').onclick = showList;
    node.querySelector('[data-save]').onclick = async () => {
      const out = { code: preset.code };
      node.querySelectorAll('[data-f]').forEach((i) => { out[i.dataset.f] = i.value; });
      try { const f = await api('POST', '/nutrition/foods', out); loadLists(); pick(f); } catch (e) { toast(e.message, true); }
    };
    showDetail(node);
  }

  async function scanNow() {
    const code = await scanBarcode();
    if (!code) return;
    try {
      results.innerHTML = '<div class="empty small">⏳ Recherche du produit…</div>';
      showList();
      const r = await api('GET', `/nutrition/barcode/${code}`);
      renderList();
      if (r.food) pick(r.food); else create({ code, name: r.name });
    } catch (e) { toast(e.message, true); renderList(); create({ code }); }
  }

  async function online(e) {
    const text = q.value.trim();
    if (text.length < 3) { toast('Tapez d\'abord le nom du produit', true); q.focus(); return; }
    const btn = e.currentTarget;
    btn.disabled = true;
    results.innerHTML = '<div class="empty small">⏳ Recherche dans Open Food Facts…</div>';
    try {
      const r = await api('GET', `/nutrition/online?q=${encodeURIComponent(text)}`);
      seq++; found = r.results; renderList();
    } catch (err) { toast(err.message, true); renderList(); }
    btn.disabled = false;
  }

  body.querySelectorAll('[data-meal]').forEach((b) => {
    b.onclick = () => {
      meal = b.dataset.meal;
      body.querySelectorAll('[data-meal]').forEach((x) => x.classList.toggle('on', x === b));
      loadLists();
    };
  });
  body.querySelectorAll('[data-tab]').forEach((b) => {
    b.onclick = () => { tab = b.dataset.tab; body.querySelectorAll('[data-tab]').forEach((x) => x.classList.toggle('on', x === b)); renderList(); };
  });
  q.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 220); };
  q.onkeydown = (e) => { if (e.key === 'Enter') { clearTimeout(timer); q.blur(); search(); } };
  body.querySelector('[data-scan]').onclick = scanNow;
  body.querySelector('[data-online]').onclick = online;
  body.querySelector('[data-quick]').onclick = quick;
  body.querySelector('[data-create]').onclick = () => create({ name: q.value.trim() });

  loadLists().catch((e) => toast(e.message, true));
  if (scan) setTimeout(scanNow, 100);
  return modal({ title: '➕ Ajouter un aliment', body, actions: [{ label: 'Terminé', cls: 'primary', value: true }] });
}
