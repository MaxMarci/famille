// 🍲 Plat composé à partir d'autres aliments (sandwich, salade, recette maison…)
import { api, el, esc, modal, toast } from '../core.js';
import { fmt, matches } from './nutrition-add.js';

/**
 * @param {{dish?:object, name?:string, items?:Array}} o  dish = plat à modifier ; items = ingrédients de départ
 * Renvoie le plat enregistré, ou null.
 */
export async function openDish({ dish = null, name = '', items = [] } = {}) {
  const saved = dish ? JSON.parse(dish.recipe) : null;
  const list = (saved ? saved.items : items).map((i) => ({ ...i }));
  const body = el(`<div class="stack">
    <label class="field">Nom du plat<input type="text" maxlength="120" placeholder="ex. Sandwich saumon avocat" value="${esc(dish?.name || name)}" data-name></label>
    <div data-items></div>
    <input type="search" placeholder="Ajouter un ingrédient…" autocomplete="off" data-q>
    <div class="nut-dish-found" data-found></div>
    <label class="field">Le tout fait combien de parts ?<input type="number" inputmode="decimal" min="0.5" max="50" step="0.5" value="${saved?.servings || 1}" data-servings></label>
    <div class="nut-result" data-total></div>
    <p class="muted small" style="margin:0">Les plats sont communs aux deux parents. Les journées déjà notées ne changent pas.</p>
  </div>`);
  const box = body.querySelector('[data-items]');
  const q = body.querySelector('[data-q]');
  const found = body.querySelector('[data-found]');
  const servings = body.querySelector('[data-servings]');

  const total = () => {
    const weight = list.reduce((s, i) => s + (Number(i.grams) || 0), 0);
    const kcal = list.reduce((s, i) => s + (i.kcal * (Number(i.grams) || 0)) / 100, 0);
    const n = Number(servings.value) || 1;
    body.querySelector('[data-total]').innerHTML = list.length
      ? `<div class="kcal"><b>${fmt(kcal / n)}</b> kcal / part</div><div class="small muted">${fmt(weight / n)} g par part · ${fmt(kcal)} kcal en tout</div>`
      : '<p class="muted small">Ajoutez les ingrédients avec leur quantité.</p>';
  };
  const draw = () => {
    box.innerHTML = '';
    list.forEach((i, n) => {
      const row = el(`<div class="nut-ing"><span>${esc(i.emoji || '🍽️')}</span><span class="txt"><span>${esc(i.name)}</span><span class="muted small">${fmt(i.kcal)} kcal / 100 g</span></span>
        <input type="number" inputmode="decimal" min="1" max="5000" value="${i.grams}" aria-label="Quantité en grammes"><span class="small">g</span>
        <button class="icon-btn" aria-label="Retirer">✕</button></div>`);
      row.querySelector('input').oninput = (e) => { i.grams = e.target.value; total(); };
      row.querySelector('button').onclick = () => { list.splice(n, 1); draw(); };
      box.appendChild(row);
    });
    total();
  };

  let habits = [];
  api('GET', '/nutrition/foods').then((r) => { habits = r.habits; }).catch(() => {});
  let timer = null; let seq = 0;
  q.oninput = () => {
    clearTimeout(timer);
    const mine = ++seq;
    const text = q.value.trim();
    if (!text) { found.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      let base = [];
      try { base = (await api('GET', `/nutrition/foods?q=${encodeURIComponent(text)}`)).results; } catch (e) { toast(e.message, true); }
      if (mine !== seq) return;
      const mineFirst = habits.filter((f) => matches(f, text)).slice(0, 5);
      const seen = new Set(mineFirst.map((f) => f.id));
      found.innerHTML = '';
      [...mineFirst, ...base.filter((f) => !seen.has(f.id))].filter((f) => f.id !== dish?.id).slice(0, 15).forEach((f) => {
        const b = el(`<div class="nut-food"><button type="button" class="nut-food-main"><span class="emo">${esc(f.emoji)}</span><span class="txt"><b>${esc(f.name)}</b><span class="muted small">${fmt(f.kcal)} kcal / 100 g</span></span></button></div>`);
        b.querySelector('button').onclick = () => {
          list.push({ food_id: f.id, name: f.name, emoji: f.emoji, kcal: f.kcal, grams: Math.round(f.last_grams || f.portion_g || 100) });
          q.value = ''; found.innerHTML = ''; seq++; draw();
        };
        found.appendChild(b);
      });
      if (!found.children.length) found.innerHTML = '<div class="empty small">Aucun aliment : scannez-le ou créez-le d\'abord.</div>';
    }, 200);
  };
  servings.oninput = total;
  draw();

  let result = null;
  await modal({ title: dish ? '✏️ Modifier le plat' : '🍲 Composer un plat', body, actions: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const payload = { name: body.querySelector('[data-name]').value, servings: servings.value, items: list.map((i) => ({ food_id: i.food_id, grams: i.grams })) };
    result = await api(dish ? 'PUT' : 'POST', dish ? `/nutrition/dishes/${dish.id}` : '/nutrition/dishes', payload);
    toast('Plat enregistré');
  } }] });
  return result;
}
