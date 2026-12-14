// 📸 Photo d'un plat : l'IA propose les aliments et les poids, on corrige avant d'ajouter
import { api, el, esc, toast } from '../core.js';
import { fmt } from './nutrition-add.js';

/** Réduit la photo avant l'envoi (et retire au passage la position GPS et les autres métadonnées). */
export async function shrink(file, max = 1280) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}

/**
 * @param {{image:string, day:string, meal:()=>string, show:Function, back:Function, done:Function}} o
 * show(node) affiche le volet ; done(state) après l'ajout au repas.
 */
export async function photoPane({ image, day, meal, show, back, done }) {
  const node = el(`<div class="stack">
    <div class="row"><button class="btn small ghost" data-back>‹ Retour</button></div>
    <img class="nut-photo" src="${image}" alt="Votre photo">
    <div data-body></div>
    <div class="nut-searchbar"><input type="text" maxlength="200" placeholder="Préciser : « riz complet », « sauce au yaourt »…" data-hint>
      <button class="btn" data-again>↻ Réanalyser</button></div>
    <p class="muted small" style="margin:0">Photo envoyée à Google Gemini, non enregistrée par l'appli. Poids estimés : vérifiez-les.</p>
  </div>`);
  const body = node.querySelector('[data-body]');
  const again = node.querySelector('[data-again]');
  let alive = true;
  let rows = [];
  node.querySelector('[data-back]').onclick = () => { alive = false; back(); };

  const kcalOf = (r) => (r.food_id ? r.options.find((o) => o.id === r.food_id).kcal : r.ai.kcal) * (Number(r.grams) || 0) / 100;

  function draw(dish) {
    body.innerHTML = '';
    if (!rows.length) {
      body.appendChild(el('<div class="empty small">Aucun aliment reconnu. Ajoutez une précision ci-dessous, ou cherchez à la main.</div>'));
      return;
    }
    if (dish) body.appendChild(el(`<div class="nut-section">${esc(dish)}</div>`));
    const list = el('<div></div>');
    const total = el('<div class="nut-result"></div>');
    const add = el('<button class="btn primary nut-wide">Ajouter à ce repas</button>');
    const sum = () => {
      total.innerHTML = `<div class="kcal"><b>${fmt(rows.reduce((s, r) => s + kcalOf(r), 0))}</b> kcal</div>`;
      add.disabled = !rows.length;
    };
    rows.forEach((r) => {
      const line = el(`<div class="nut-seen">
        <div class="head"><b>${esc(r.name)}</b><span class="muted small" data-k></span><button class="icon-btn" aria-label="Retirer">✕</button></div>
        <div class="set"><select aria-label="Aliment correspondant">
          ${r.options.map((o) => `<option value="${o.id}">${esc(o.emoji)} ${esc(o.name)} · ${fmt(o.kcal)} kcal/100 g</option>`).join('')}
          <option value="">🤖 Estimation de l'IA · ${fmt(r.ai.kcal)} kcal/100 g</option></select>
          <input type="number" inputmode="decimal" min="1" max="5000" value="${r.grams}" aria-label="Quantité en grammes"><span class="small">g</span></div>
      </div>`);
      const select = line.querySelector('select');
      const k = () => { line.querySelector('[data-k]').textContent = `${fmt(kcalOf(r))} kcal`; };
      select.value = r.food_id || '';
      select.onchange = () => { r.food_id = Number(select.value) || null; k(); sum(); };
      line.querySelector('input').oninput = (e) => { r.grams = e.target.value; k(); sum(); };
      line.querySelector('button').onclick = () => { rows.splice(rows.indexOf(r), 1); line.remove(); sum(); };
      k();
      list.appendChild(line);
    });
    add.onclick = async () => {
      add.disabled = true;
      try {
        const items = rows.map((r) => (r.food_id ? { food_id: r.food_id, grams: r.grams } : { name: r.name, ai: r.ai, grams: r.grams }));
        const state = await api('POST', '/nutrition/photo/add', { day, meal: meal(), items });
        toast(`✅ ${items.length} aliment${items.length > 1 ? 's' : ''} ajouté${items.length > 1 ? 's' : ''}`);
        done(state);
      } catch (e) { add.disabled = false; toast(e.message, true); }
    };
    body.append(list, total, add);
    sum();
  }

  async function analyze() {
    again.disabled = true;
    body.innerHTML = '<div class="empty small">⏳ Analyse de la photo…</div>';
    try {
      const r = await api('POST', '/nutrition/photo', { image, hint: node.querySelector('[data-hint]').value });
      if (!alive) return;
      rows = r.items.map((i) => ({ ...i, food_id: i.pick }));
      draw(r.dish);
    } catch (e) {
      rows = [];
      body.innerHTML = '';
      body.appendChild(el(`<div class="empty small">${esc(e.message)}</div>`));
    }
    again.disabled = false;
  }
  again.onclick = analyze;

  show(node);
  await analyze();
}
