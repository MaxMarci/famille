// 🌳 Temps passé dehors — ajout d'une sortie pour plusieurs membres, sondage quotidien, carte du suivi
import { api, state, el, esc, modal, toast, todayKey, fmtDay, nowHM } from '../core.js';

const DURATIONS = [15, 30, 45, 60, 90, 120, 180];
const POLL = [0, 30, 60, 90, 120, 180];

/** 45 → « 45 min », 90 → « 1 h 30 » */
export const fmtMin = (n) => {
  const v = Math.round(n || 0);
  return v < 60 ? `${v} min` : `${Math.floor(v / 60)} h${v % 60 ? ` ${String(v % 60).padStart(2, '0')}` : ''}`;
};
const entries = (data, id, d) => data.outdoor.filter((r) => r.member_id === id && r.day === d);
/** Total du jour en minutes, null si rien n'est noté (0 = « pas sorti »). */
export const dayTotal = (data, id, d) => {
  const rows = entries(data, id, d);
  return rows.length ? rows.reduce((s, r) => s + r.minutes, 0) : null;
};
const tracked = (data) => state.members.filter((m) => data.profiles.find((p) => p.member_id === m.id)?.outdoor_on);
const missing = (data, d) => tracked(data).filter((m) => dayTotal(data, m.id, d) == null);
const dayText = (d) => (d === todayKey() ? 'aujourd\'hui' : fmtDay(d));

function askMinutes() {
  const v = prompt('Temps passé dehors (minutes)');
  if (v == null) return null;
  const n = Math.round(Number(v.replace(',', '.')));
  if (!(n > 0 && n <= 1440)) { toast('Durée invalide', true); return null; }
  return n;
}

/** Ajouter une sortie pour une ou plusieurs personnes. Renvoie le nouvel état, ou null si abandon. */
export async function openAdd(data, day, preselected = []) {
  const people = tracked(data);
  const sel = new Set(preselected);
  let minutes = null; let kind = null; let out = null;
  const body = el('<div class="stack out-form"></div>');
  const paint = () => {
    const custom = minutes && !DURATIONS.includes(minutes);
    const all = people.every((m) => sel.has(m.id));
    body.innerHTML = `
      <h3>Qui ?</h3>
      <div class="chips">${people.map((m) => `<button type="button" class="chip ${sel.has(m.id) ? 'on' : ''}" aria-pressed="${sel.has(m.id)}" data-who="${m.id}" style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`).join('')}
        ${people.length > 1 ? `<button type="button" class="chip ${all ? 'on' : ''}" aria-pressed="${all}" data-all>👪 Tous</button>` : ''}</div>
      <h3>Combien de temps ?</h3>
      <div class="chips">${DURATIONS.map((n) => `<button type="button" class="chip day ${minutes === n ? 'on' : ''}" aria-pressed="${minutes === n}" data-min="${n}">${fmtMin(n)}</button>`).join('')}
        <button type="button" class="chip day ${custom ? 'on' : ''}" data-min="other">⏱️ ${custom ? fmtMin(minutes) : 'Autre'}</button></div>
      <h3>Où ? <span class="muted small">(facultatif)</span></h3>
      <div class="chips">${data.outdoor_kinds.map((k) => `<button type="button" class="chip ${kind === k.id ? 'on' : ''}" aria-pressed="${kind === k.id}" data-kind="${k.id}"><span class="av">${k.icon}</span>${esc(k.label)}</button>`).join('')}</div>`;
  };
  body.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const { who, min, kind: k } = b.dataset;
    if (who) { const id = Number(who); if (!sel.delete(id)) sel.add(id); }
    if ('all' in b.dataset) { const all = people.every((m) => sel.has(m.id)); sel.clear(); if (!all) people.forEach((m) => sel.add(m.id)); }
    if (min) minutes = min === 'other' ? askMinutes() ?? minutes : Number(min);
    if (k) kind = kind === k ? null : k;
    paint();
  };
  paint();
  await modal({ title: `🌳 Temps dehors, ${dayText(day)}`, body, actions: [{ label: 'Annuler', value: null }, { label: 'Ajouter', cls: 'primary', onClick: async () => {
    if (!sel.size) throw new Error('Choisissez au moins une personne');
    if (!minutes) throw new Error('Choisissez une durée');
    out = await api('POST', '/activity/outdoor', { member_ids: [...sel], day, minutes, kind });
    toast(`🌳 ${fmtMin(minutes)} dehors : ${people.filter((m) => sel.has(m.id)).map((m) => m.name).join(', ')}`);
  } }] });
  return out;
}

/** Sondage du jour : une réponse par personne pas encore notée. Renvoie le nouvel état, ou null si abandon. */
export async function openPoll(data, day) {
  const todo = missing(data, day);
  const done = tracked(data).filter((m) => !todo.includes(m));
  if (!todo.length) { toast('🌳 Tout est déjà noté pour ce jour'); return null; }
  const ans = new Map(); let out = null;
  const body = el('<div class="stack out-poll"></div>');
  const options = (id, v) => {
    const custom = v != null && !POLL.includes(v);
    return `<div class="chips">${POLL.map((n) => `<button type="button" class="chip day ${v === n ? 'on' : ''}" aria-pressed="${v === n}" data-id="${id}" data-min="${n}">${n ? fmtMin(n) : '🏠 Pas sorti'}</button>`).join('')}
      <button type="button" class="chip day ${custom ? 'on' : ''}" data-id="${id}" data-min="other">⏱️ ${custom ? fmtMin(v) : 'Autre'}</button></div>`;
  };
  const paint = () => {
    const vals = todo.map((m) => ans.get(m.id));
    const same = vals.every((v) => v === vals[0]) ? vals[0] : null;
    body.innerHTML = `
      ${todo.length > 1 ? `<section class="out-all"><b>👪 Pareil pour tous</b>${options('all', same)}</section>` : ''}
      ${todo.map((m) => `<section style="--c:${m.color}"><b>${esc(m.avatar)} ${esc(m.name)}</b>${options(m.id, ans.get(m.id))}</section>`).join('')}
      ${done.length ? `<p class="muted small" style="margin:0">Déjà noté : ${done.map((m) => `${esc(m.name)} (${fmtMin(dayTotal(data, m.id, day))})`).join(', ')}</p>` : ''}`;
  };
  body.onclick = (e) => {
    const b = e.target.closest('[data-min]');
    if (!b) return;
    const v = b.dataset.min === 'other' ? askMinutes() : Number(b.dataset.min);
    if (v == null) return;
    const ids = b.dataset.id === 'all' ? todo.map((m) => m.id) : [Number(b.dataset.id)];
    ids.forEach((id) => ans.set(id, v));
    paint();
  };
  paint();
  await modal({ title: `🌳 Combien de temps dehors, ${dayText(day)} ?`, body, isDirty: () => ans.size > 0, actions: [{ label: 'Plus tard', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: async () => {
    if (!ans.size) throw new Error('Répondez pour au moins une personne');
    out = await api('PUT', '/activity/outdoor/poll', { day, answers: [...ans].map(([member_id, minutes]) => ({ member_id, minutes })) });
    toast(out.skipped.length ? `Enregistré. Déjà noté entre-temps : ${out.skipped.join(', ')}` : '🌳 C\'est noté, merci !');
  } }] });
  return out;
}

/** Bandeau de la page Aujourd'hui, à partir de l'heure du sondage et tant qu'il manque une réponse. */
export function pollBanner(data, onDone) {
  const time = data.outdoor_poll_time;
  const todo = time && nowHM() >= time ? missing(data, data.today) : [];
  if (!todo.length) return null;
  const b = el(`<button class="card out-banner"><span class="emo">🌳</span><span><b>Combien de temps dehors aujourd'hui ?</b><br>
    <span class="small muted">À noter : ${todo.map((m) => esc(m.name)).join(', ')}</span></span></button>`);
  b.onclick = async () => { if (await openPoll(data, data.today)) onDone(); };
  return b;
}

async function removeEntry(data, row, m) {
  const others = data.outdoor.filter((r) => r.batch === row.batch && r.id !== row.id).map((r) => state.memberMap.get(r.member_id)?.name).filter(Boolean);
  const del = (all) => async () => { out = await api('DELETE', `/activity/outdoor/${row.id}${all ? '?all=1' : ''}`); };
  let out = null;
  await modal({
    title: 'Supprimer cette sortie ?',
    body: `<p>${row.minutes ? fmtMin(row.minutes) : 'Pas sorti'}, ${esc(m.name)}${others.length ? `. Notée aussi pour ${esc(others.join(', '))}` : ''}.</p>`,
    actions: [{ label: 'Annuler', value: null },
      ...(others.length ? [{ label: 'Pour tous', onClick: del(true) }] : []),
      { label: others.length ? `Pour ${m.name}` : 'Supprimer', cls: 'primary', onClick: del(false) }],
  });
  return out;
}

/** Carte « Temps dehors » de la page Suivi. `ui` : état et petits graphiques de activity.js */
export function outdoorCard(m, p, ui) {
  const { S } = ui;
  const { data } = S;
  const goal = p.outdoor_goal;
  const rows = entries(data, m.id, S.day);
  const total = dayTotal(data, m.id, S.day);
  const ok = total >= goal;
  const vals = ui.rangeDays().map((d) => { const v = dayTotal(data, m.id, d); return { day: d, v, cls: v >= goal ? 'ok' : '' }; });
  const week = ui.weekDays(S.day).reduce((s, d) => s + (dayTotal(data, m.id, d) || 0), 0);
  const people = tracked(data);
  const todo = missing(data, S.day);
  const kindOf = (r) => data.outdoor_kinds.find((k) => k.id === r.kind);
  const card = el(`<section class="card act-card">
    <div class="row act-title"><h2>🌳 Temps dehors</h2><span class="spacer"></span><button class="btn small primary" data-add>＋ Ajouter</button></div>
    <div class="act-ring-wrap" data-add>
      ${ui.ring(total || 0, goal, ok ? 'var(--ok)' : m.color)}
      <div class="act-ring-txt"><b>${total == null ? '–' : fmtMin(total)}</b><span class="muted small">${total == null ? 'pas encore noté' : total === 0 ? 'pas sorti' : `/ ${fmtMin(goal)}`}</span>${ok ? '<span class="act-goal">🎉 Objectif</span>' : ''}</div>
    </div>
    ${rows.length ? `<div class="chips act-list">${rows.map((r) => `<button class="chip" data-rm="${r.id}" aria-label="Supprimer ${r.minutes ? fmtMin(r.minutes) : 'pas sorti'}">${r.minutes ? `${kindOf(r)?.icon || '🌳'} ${fmtMin(r.minutes)}` : '🏠 Pas sorti'} ✕</button>`).join('')}</div>` : ''}
    ${todo.length ? `<button class="btn" data-poll>📝 Répondre au sondage (${todo.length} à noter)</button>` : ''}
    ${ui.bars(vals, { goal, fmt: fmtMin })}
    ${people.length > 1 ? `<div class="out-family">${people.map((x) => {
      const t = dayTotal(data, x.id, S.day);
      const g = data.profiles.find((y) => y.member_id === x.id).outdoor_goal;
      return `<button data-who="${x.id}" style="--c:${x.color}"><span class="out-name">${esc(x.avatar)} ${esc(x.name)}</span><span class="out-bar"><i style="width:${Math.min(100, ((t || 0) / g) * 100)}%"></i></span><span class="out-val">${t == null ? '–' : fmtMin(t)}</span></button>`;
    }).join('')}</div>` : ''}
    <div class="row small muted act-foot"><span>Semaine : ${fmtMin(week)}</span><span class="spacer"></span><span>${esc(ui.dayLabel(S.day))}</span></div>
  </section>`);
  const apply = (d) => { if (d) { S.data = d; ui.draw(); } };
  card.querySelectorAll('[data-add]').forEach((b) => { b.onclick = async () => apply(await openAdd(S.data, S.day, [m.id])); });
  card.querySelector('[data-poll]')?.addEventListener('click', async () => apply(await openPoll(S.data, S.day)));
  card.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = async () => apply(await removeEntry(S.data, rows.find((r) => r.id === Number(b.dataset.rm)), m)); });
  card.querySelectorAll('[data-who]').forEach((b) => { b.onclick = () => { S.member = Number(b.dataset.who); ui.draw(); }; });
  ui.bindBars(card);
  return card;
}
