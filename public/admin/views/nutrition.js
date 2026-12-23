// 🥗 Nutrition — jauge calories, repas du jour, eau, conseils et bilan
import { api, state as app, el, esc, modal, toast, confirmBox, todayKey, addDays, fromKey } from '../core.js';
import { MEALS, mealNow, fmt, openAdd } from './nutrition-add.js';
import { editProfile } from './nutrition-profile.js';
import { openDish } from './nutrition-dish.js';

const S = { data: null, hist: null, day: null, range: 7 };
let VIEW = null;

const dayLabel = (k) => (k === todayKey() ? 'Aujourd\'hui' : k === addDays(todayKey(), -1) ? 'Hier'
  : fromKey(k).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'short' }));

async function load() {
  S.data = await api('GET', `/nutrition/state?day=${S.day}`);
  S.hist = S.data.profile ? await api('GET', `/nutrition/history?days=${S.range}`) : null;
}
async function apply(data) {
  S.data = data.day === S.day ? data : await api('GET', `/nutrition/state?day=${S.day}`);
  S.hist = await api('GET', `/nutrition/history?days=${S.range}`);
  draw();
}

/** Arc de jauge (demi-cercle) : consommé / budget. */
export function gauge(value, goal) {
  const r = 90; const len = Math.PI * r;
  const pct = goal ? value / goal : 0;
  const color = pct > 1.1 ? 'var(--danger)' : pct > 1 ? 'var(--warn)' : 'var(--ok)';
  const d = `M ${110 - r} 108 A ${r} ${r} 0 0 1 ${110 + r} 108`;
  return `<svg viewBox="0 0 220 122" class="nut-gauge" role="img" aria-label="${fmt(value)} kcal sur ${fmt(goal)}">
    <path d="${d}" fill="none" stroke="var(--bg3)" stroke-width="18" stroke-linecap="round"/>
    ${value > 0 ? `<path d="${d}" fill="none" stroke="${color}" stroke-width="18" stroke-linecap="round" stroke-dasharray="${(len * Math.min(1, pct)).toFixed(1)} ${(len + 40).toFixed(1)}"/>` : ''}
  </svg>`;
}

function macro(label, value, goal, color) {
  const pct = goal ? Math.min(100, (value / goal) * 100) : 0;
  return `<div class="nut-macro"><div class="row"><b>${label}</b><span class="spacer"></span><span class="small muted">${fmt(value)} / ${fmt(goal)} g</span></div>
    <div class="nut-bar"><i style="width:${pct}%;background:${color}"></i></div></div>`;
}

function summaryCard() {
  const d = S.data; const t = d.targets;
  const budget = t.kcal + t.bonus;
  const left = budget - d.totals.kcal;
  return `<section class="card nut-summary">
    <div class="nut-gauge-wrap">${gauge(d.totals.kcal, budget)}
      <div class="nut-gauge-txt"><b>${fmt(Math.abs(left))}</b><span class="muted small">kcal ${left >= 0 ? 'restantes' : 'au-dessus'}</span></div></div>
    <div class="row small nut-gauge-sub"><span>Mangé <b>${fmt(d.totals.kcal)}</b></span><span class="spacer"></span>
      <span>Objectif <b>${fmt(t.kcal)}</b>${t.bonus ? ` <span class="badge ok">+${fmt(t.bonus)} sport</span>` : ''}</span></div>
    ${macro('Protéines', d.totals.protein, t.protein, '#e0636f')}
    ${macro('Glucides', d.totals.carbs, t.carbs, '#e3a33b')}
    ${macro('Lipides', d.totals.fat, t.fat, '#8b7cf0')}
    ${macro('Fibres', d.totals.fiber, t.fiber, '#3aa676')}
    ${d.activity.sport && !t.bonus ? `<div class="small muted">💪 Séance notée : environ ${fmt(d.activity.sport_kcal)} kcal dépensées (non ajoutées au budget).</div>` : ''}
    ${d.activity.alcohol ? `<div class="small muted">🍷 ${fmt(d.activity.alcohol, 1)} unité(s) notée(s) dans « Mon suivi » : au moins ${fmt(d.activity.alcohol * 70)} kcal, à ajouter ici si vous voulez les compter.</div>` : ''}
  </section>`;
}

function waterCard() {
  const d = S.data; const goal = d.targets.water;
  const glasses = Math.ceil(goal / 250); const full = Math.floor(d.water / 250);
  return `<section class="card nut-water">
    <div class="row"><h2>💧 Eau</h2><span class="spacer"></span><b>${fmt(d.water / 1000, 2)} L</b><span class="muted small">/ ${fmt(goal / 1000, 1)} L</span></div>
    <div class="nut-glasses">${Array.from({ length: Math.max(glasses, Math.min(full, 16)) }, (_, i) => `<i class="${i < full ? 'on' : ''}"></i>`).join('')}</div>
    <div class="row"><button class="btn small" data-water="-250" ${d.water ? '' : 'disabled'} aria-label="Retirer un verre">−</button>
      <button class="btn small primary" data-water="250">＋ Verre 25 cl</button><button class="btn small" data-water="500">＋ 50 cl</button></div>
  </section>`;
}

function mealsCards() {
  return MEALS.map((m) => {
    const list = S.data.entries.filter((e) => e.meal === m.id);
    const kcal = list.reduce((s, e) => s + e.kcal, 0);
    return `<section class="card nut-meal">
      <div class="row"><h2>${m.icon} ${m.label}</h2><span class="spacer"></span><b class="small">${list.length ? `${fmt(kcal)} kcal` : ''}</b>
        <button class="btn small primary" data-add="${m.id}">＋ Ajouter</button></div>
      ${list.map((e) => `<button class="nut-entry" data-entry="${e.id}"><span class="emo">${esc(e.emoji || '🍽️')}</span>
        <span class="txt"><span>${esc(e.name)}</span><span class="muted small">${e.grams ? `${fmt(e.grams)} g` : 'saisie rapide'}${e.protein != null ? ` · ${fmt(e.protein)} g prot.` : ''}</span></span>
        <b>${fmt(e.kcal)}</b></button>`).join('')}
      ${list.filter((e) => e.food_id && e.grams).length > 1 ? `<button class="btn small ghost nut-copy" data-mkdish="${m.id}">🍲 Enregistrer comme plat</button>` : ''}
      ${list.length ? '' : `<button class="btn small ghost nut-copy" data-copy="${m.id}">⤵️ Reprendre ${S.day === todayKey() ? 'celui d\'hier' : 'la veille'}</button>`}
    </section>`;
  }).join('');
}

function adviceCard() {
  if (!S.data.advice.length) return '';
  return `<section class="card nut-advice"><h2>💡 Conseils</h2>
    ${S.data.advice.map((a) => `<div class="nut-tip ${a.level}"><span>${a.icon}</span><p>${esc(a.text)}</p></div>`).join('')}</section>`;
}

function weightChart(weights, target) {
  if (weights.length < 2) return '';
  const all = weights.map((w) => w.kg).concat(target ? [target] : []);
  const min = Math.min(...all) - 0.5; const max = Math.max(...all) + 0.5;
  const t0 = fromKey(weights[0].day).getTime(); const span = fromKey(weights[weights.length - 1].day).getTime() - t0 || 1;
  const xy = (w) => `${(4 + ((fromKey(w.day).getTime() - t0) / span) * 292).toFixed(1)},${(66 - ((w.kg - min) / (max - min)) * 62).toFixed(1)}`;
  const ty = target ? 66 - ((target - min) / (max - min)) * 62 : 0;
  return `<svg viewBox="0 0 300 70" class="nut-weight">${target ? `<line x1="0" x2="300" y1="${ty}" y2="${ty}"/>` : ''}
    <polyline points="${weights.map(xy).join(' ')}"/>${weights.map((w) => { const [x, y] = xy(w).split(','); return `<circle cx="${x}" cy="${y}" r="3"/>`; }).join('')}</svg>`;
}

function reviewCard() {
  const h = S.hist; const t = S.data.targets; const today = todayKey();
  const byDay = new Map(h.days.map((r) => [r.day, r]));
  const water = new Map(h.water.map((r) => [r.day, r.ml]));
  const days = Array.from({ length: S.range }, (_, i) => addDays(today, i - S.range + 1));
  // moyennes : jours terminés avec au moins 2 repas notés
  const complete = days.filter((d) => d < today && (byDay.get(d)?.meals || 0) >= 2).map((d) => byDay.get(d));
  const avg = (k) => (complete.length ? complete.reduce((s, r) => s + (r[k] || 0), 0) / complete.length : null);
  const wDays = days.filter((d) => d < today && water.get(d));
  const wAvg = wDays.length ? wDays.reduce((s, d) => s + water.get(d), 0) / wDays.length : null;
  const inGoal = complete.filter((r) => r.kcal <= t.kcal * 1.05 && r.kcal >= t.kcal * 0.85).length;
  const top = Math.max(t.kcal * 1.15, ...days.map((d) => byDay.get(d)?.kcal || 0));
  const W = 300; const H = 80; const bw = W / S.range;
  const bars = days.map((d, i) => {
    const v = byDay.get(d)?.kcal || 0;
    const height = v ? Math.max(3, (v / top) * H) : 2;
    const cls = !v ? 'none' : v > t.kcal * 1.1 ? 'over' : d === today ? 'now' : 'ok';
    return `<g data-day="${d}"><rect class="hit" x="${i * bw}" y="0" width="${bw}" height="${H + 14}"/>
      <rect class="${cls} ${d === S.day ? 'sel' : ''}" x="${i * bw + bw * 0.18}" y="${H - height}" width="${bw * 0.64}" height="${height}" rx="2"><title>${esc(dayLabel(d))} : ${fmt(v)} kcal</title></rect>
      ${S.range === 7 ? `<text x="${i * bw + bw / 2}" y="${H + 12}">${'DLMMJVS'[fromKey(d).getDay()]}</text>` : ''}</g>`;
  }).join('');
  const weights = h.weights;
  const last = weights[weights.length - 1];
  const diff = weights.length > 1 ? last.kg - weights[0].kg : 0;
  return `<section class="card nut-review">
    <div class="row"><h2>📊 Bilan</h2><span class="spacer"></span>
      <button class="chip day ${S.range === 7 ? 'on' : ''}" data-range="7">7 j</button><button class="chip day ${S.range === 30 ? 'on' : ''}" data-range="30">30 j</button></div>
    <svg viewBox="0 0 ${W} ${H + 14}" class="nut-bars"><line x1="0" x2="${W}" y1="${H - (t.kcal / top) * H}" y2="${H - (t.kcal / top) * H}"/>${bars}</svg>
    <div class="nut-stats">
      <div><b>${avg('kcal') == null ? '–' : fmt(avg('kcal'))}</b><span>kcal / jour</span></div>
      <div><b>${avg('protein') == null ? '–' : `${fmt(avg('protein'))} g`}</b><span>protéines</span></div>
      <div><b>${wAvg == null ? '–' : `${fmt(wAvg / 1000, 1)} L`}</b><span>eau</span></div>
      <div><b>${complete.length ? `${inGoal}/${complete.length}` : '–'}</b><span>jours dans la cible</span></div>
    </div>
    <div class="row"><h3>⚖️ Poids</h3><span class="spacer"></span>${last ? `<b>${fmt(last.kg, 1)} kg</b>${weights.length > 1 ? `<span class="badge">${diff > 0 ? '+' : ''}${fmt(diff, 1)} kg</span>` : ''}` : ''}
      <button class="btn small" data-weigh>Me peser</button></div>
    ${weightChart(weights, S.data.profile.target_kg)}
    <div class="row small"><a href="/api/nutrition/export.csv" download>⬇️ Exporter le journal (CSV)</a></div>
  </section>`;
}

async function weigh() {
  const body = el(`<label class="field">Poids ce matin (kg)<input type="number" inputmode="decimal" step="0.1" min="35" max="300" value="${S.data.profile.weight_kg}"></label>`);
  await modal({ title: '⚖️ Me peser', body, actions: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: async () => {
    await apply(await api('PUT', '/nutrition/weight', { day: todayKey(), kg: body.querySelector('input').value }));
  } }] });
}

async function editEntry(e) {
  const body = el(`<div class="stack">
    <b>${esc(e.emoji || '')} ${esc(e.name)}</b>
    <label class="field">${e.grams ? 'Quantité (g ou ml)' : 'Calories'}<input type="number" inputmode="decimal" min="0" value="${e.grams || e.kcal}" data-v></label>
    <label class="field">Repas<select data-meal>${MEALS.map((m) => `<option value="${m.id}" ${m.id === e.meal ? 'selected' : ''}>${m.label}</option>`).join('')}</select></label></div>`);
  await modal({ title: 'Modifier', body, actions: [
    { label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => { await apply(await api('DELETE', `/nutrition/entries/${e.id}`)); } },
    { label: 'Annuler', value: null },
    { label: 'Enregistrer', cls: 'primary', onClick: async () => {
      const v = body.querySelector('[data-v]').value;
      await apply(await api('PUT', `/nutrition/entries/${e.id}`, { meal: body.querySelector('[data-meal]').value, [e.grams ? 'grams' : 'kcal']: v }));
    } }] });
}

async function profileFlow() {
  const data = await editProfile(S.data);
  if (data) { S.day = data.day; await apply(data); }
}

const add = (opts = {}) => openAdd({ day: S.day, onChange: (d) => { apply(d); }, ...opts });

function draw() {
  const view = VIEW;
  if (!view || !S.data) return;
  const d = S.data; const t = todayKey();
  if (!d.profile) {
    view.innerHTML = `<div class="page-head"><div><h1>🥗 Nutrition</h1><div class="muted small">Journal alimentaire personnel</div></div></div>
      <section class="card nut-welcome"><span class="big">🥗</span><h2>Bienvenue ${esc(d.me.name)}</h2>
        <p>Répondez à quelques questions (2 minutes) pour calculer votre objectif de calories, de protéines et d'eau.</p>
        <p class="muted small">🔒 Votre profil et votre journal ne sont visibles que depuis votre compte.</p>
        <button class="btn primary" data-start>Commencer</button></section>`;
    view.querySelector('[data-start]').onclick = profileFlow;
    return;
  }
  view.innerHTML = `
    <div class="page-head"><div><h1>🥗 Nutrition</h1><div class="muted small">Journal de ${esc(d.me.name)} · 🔒 privé</div></div>
      <div class="actions"><button class="btn" data-profile>⚙️ Objectifs</button></div></div>
    <div class="nut-daynav">
      <button class="icon-btn" data-d="-1" aria-label="Jour précédent">‹</button>
      <button class="btn ghost" data-today><b>${esc(dayLabel(S.day))}</b></button>
      <button class="icon-btn" data-d="1" ${S.day >= t ? 'disabled' : ''} aria-label="Jour suivant">›</button>
      <span class="spacer"></span>
      <button class="btn" data-scan aria-label="Scanner un code-barres">📷<span class="nut-hide-s"> Scanner</span></button>
      <button class="btn primary" data-add="">＋ Aliment</button>
    </div>
    <div class="nut-layout">
      <div class="stack nut-col">${summaryCard()}${waterCard()}${adviceCard()}</div>
      <div class="stack nut-col">${mealsCards()}</div>
      <div class="stack nut-col">${reviewCard()}</div>
    </div>
    <p class="muted small nut-credits">Aliments : table Ciqual 2025 (Anses, Licence Ouverte). Produits : Open Food Facts (ODbL). Objectifs indicatifs, pas un avis médical.</p>`;

  const go = async (k) => { S.day = k; await load(); draw(); };
  view.querySelectorAll('[data-d]').forEach((b) => { b.onclick = () => go(addDays(S.day, Number(b.dataset.d))); });
  view.querySelector('[data-today]').onclick = () => go(t);
  view.querySelector('[data-profile]').onclick = profileFlow;
  view.querySelector('[data-scan]').onclick = () => add({ scan: true, meal: mealNow() });
  view.querySelectorAll('[data-add]').forEach((b) => { b.onclick = () => add(b.dataset.add ? { meal: b.dataset.add } : {}); });
  view.querySelectorAll('[data-entry]').forEach((b) => { b.onclick = () => editEntry(d.entries.find((e) => e.id === Number(b.dataset.entry))); });
  view.querySelectorAll('[data-copy]').forEach((b) => {
    b.onclick = async () => {
      try { await apply(await api('POST', '/nutrition/copy', { from: addDays(S.day, -1), to: S.day, meal: b.dataset.copy })); } catch (e) { toast(e.message, true); }
    };
  });
  view.querySelectorAll('[data-mkdish]').forEach((b) => {
    b.onclick = async () => {
      const items = d.entries.filter((e) => e.meal === b.dataset.mkdish && e.food_id && e.grams)
        .map((e) => ({ food_id: e.food_id, name: e.name, emoji: e.emoji, grams: e.grams, kcal: (e.kcal / e.grams) * 100 }));
      const saved = await openDish({ items });
      if (saved) toast(`🍲 « ${saved.name} » enregistré : retrouvez-le en tapant son nom`);
    };
  });
  view.querySelectorAll('[data-water]').forEach((b) => {
    b.onclick = async () => { await apply(await api('POST', '/nutrition/water', { day: S.day, delta: Number(b.dataset.water) })); };
  });
  view.querySelectorAll('[data-range]').forEach((b) => { b.onclick = async () => { S.range = Number(b.dataset.range); await load(); draw(); }; });
  view.querySelectorAll('.nut-bars g[data-day]').forEach((g) => { g.onclick = () => go(g.dataset.day); });
  view.querySelector('[data-weigh]').onclick = weigh;
}

export default async function nutrition(view) {
  VIEW = view;
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  S.day = q.get('day') || todayKey();
  try {
    await load();
  } catch (e) {
    view.innerHTML = `<div class="empty card"><span class="big">🥗</span>${esc(e.message)}</div>`;
    return () => { VIEW = null; };
  }
  draw();
  // raccourcis : #/nutrition?add=1 ou ?scan=1
  if (S.data.profile && (q.get('add') || q.get('scan'))) {
    history.replaceState(null, '', '#/nutrition');
    add({ scan: !!q.get('scan') });
  }
  const onVis = async () => {
    if (document.visibilityState !== 'visible' || document.querySelector('.modal-back, .nut-scan')) return;
    await load(); draw();
  };
  document.addEventListener('visibilitychange', onVis);
  return () => { VIEW = null; document.removeEventListener('visibilitychange', onVis); };
}

// ------------------------------------------------------------------ encart de la page Aujourd'hui
export async function todayWidget(container) {
  const me = app.members.find((m) => m.role === 'parent');
  if (!me) return;
  let d;
  try { d = await api('GET', '/nutrition/state'); } catch { container.innerHTML = ''; return; }
  const t = d.targets;
  container.innerHTML = `<div class="act-strip card">
    <a href="#/nutrition" class="act-strip-title"><b>🥗 <span class="wide">Nutrition</span></b></a>
    ${t ? `<a href="#/nutrition" class="act-pill ${d.totals.kcal > (t.kcal + t.bonus) * 1.1 ? '' : 'ok'}">🔥 ${fmt(d.totals.kcal)}<span class="muted wide"> / ${fmt(t.kcal + t.bonus)}</span></a>
      <button class="act-pill" data-add>＋ Aliment</button><button class="act-pill" data-scan aria-label="Scanner un produit">📷</button>
      <button class="act-pill" data-water aria-label="Ajouter un verre d'eau">💧 ${fmt(d.water / 1000, 2)} L ＋</button>`
    : '<a href="#/nutrition" class="act-pill">Définir mon objectif</a>'}
  </div>`;
  const refresh = () => todayWidget(container);
  container.querySelector('[data-add]')?.addEventListener('click', () => openAdd({ day: d.today, onChange: refresh }));
  container.querySelector('[data-scan]')?.addEventListener('click', () => openAdd({ day: d.today, scan: true, onChange: refresh }));
  container.querySelector('[data-water]')?.addEventListener('click', async () => {
    await api('POST', '/nutrition/water', { day: d.today, delta: 250 });
    toast('💧 +25 cl'); refresh();
  });
}
