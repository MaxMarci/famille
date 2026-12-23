import { api, state, el, esc, avatars, itemColor, todayKey, addDays, nowHM, fmtDay, memberFilter, guard, toast } from '../core.js';
import { editRoutine, editTask, completeTask } from '../editors.js';
import { pushSupported, currentSubscription, subscribe } from '../push-client.js';
import { todayCard } from './care.js';
import { todayWidget as activityStrip } from './activity.js';
import { todayWidget as nutritionStrip } from './nutrition.js';

let filter = null;
let showPast = false;

export default async function today(view) {
  const tk = todayKey();
  let [agenda, allTasks, sick, meals] = await Promise.all([
    api('GET', `/agenda?from=${tk}&to=${addDays(tk, 1)}`),
    api('GET', '/tasks'),
    api('GET', '/health/summary').catch(() => []),
    state.me.modules?.meals ? api('GET', '/meals/today').catch(() => []) : [],
  ]);
  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Bonjour' : hour < 18 ? 'Bon après-midi' : 'Bonsoir';
  const firstName = (state.me.name || '').split(' ')[0];

  view.innerHTML = `
    <div class="page-head">
      <div><h1>${hello} ${esc(firstName)} 👋</h1><div class="muted cap">${esc(fmtDay(tk))}${agenda[tk].holiday ? ` · 🌴 ${esc(agenda[tk].holiday)}` : ''}</div></div>
      <div class="actions">
        <button class="btn" id="add-routine">＋ Routine</button>
        <button class="btn primary" id="add-task">＋ Tâche</button>
      </div>
    </div>
    <div id="push-banner"></div>
    <div id="health-banner"></div>
    <div id="care-banner"></div>
    <div id="meal-banner"></div>
    <div id="activity-strip"></div>
    <div id="nutrition-strip"></div>
    <div id="filter" style="margin-bottom:16px"></div>
    <div class="grid grid-2">
      <section class="card"><div class="row" style="margin-bottom:12px"><h2>📋 Aujourd'hui</h2><span class="spacer"></span><span class="badge accent" id="now-clock"></span></div><div id="tl-today" class="timeline"></div></section>
      <div class="stack" style="gap:16px">
        <section class="card"><h2 style="margin-bottom:12px">⚡ Tâches à surveiller</h2><div id="focus" class="timeline"></div></section>
        <section class="card"><h2 style="margin-bottom:12px">🌅 Demain</h2><div id="tl-tomorrow" class="timeline"></div></section>
      </div>
    </div>`;

  view.querySelector('#filter').appendChild(memberFilter(filter, (id) => { filter = id; draw(); }));
  view.querySelector('#add-routine').onclick = async () => { if (await editRoutine()) refresh(); };
  view.querySelector('#add-task').onclick = async () => { if (await editTask(null, { due_date: tk })) refresh(); };

  // met à jour les listes sur place, sans perdre la position dans la page
  async function refresh() {
    [agenda, allTasks] = await guard(() => Promise.all([api('GET', `/agenda?from=${tk}&to=${addDays(tk, 1)}`), api('GET', '/tasks')]));
    if (view.querySelector('#tl-today')) draw();
  }

  const keep = (it) => filter == null || (it.member_ids || []).includes(filter) || !(it.member_ids || []).length;

  const isPast = (it, now) => !!it.start && (it.end ? it.end <= now : it.start < now) && !it.all_day;

  function line(it, dayKey, isToday) {
    const now = nowHM();
    const past = isToday && isPast(it, now);
    const isNow = isToday && it.start && it.end && it.start <= now && now < it.end;
    const n = el(`<div class="tl-item clickable ${past ? 'past' : ''} ${isNow ? 'now' : ''} ${it.checked ? 'done' : ''}" style="--c:${itemColor(it)}">
      <span class="time">${it.all_day ? '<span class="small muted">Journée</span>' : esc(it.start || '')}</span>
      <span class="emo">${esc(it.icon)}</span>
      <span class="title">${esc(it.title)}${it.late ? ' <span class="badge late">en retard</span>' : ''}
        <div class="sub">${it.end ? `jusqu'à ${esc(it.end)}` : ''}${it.location ? ` · 📍 ${esc(it.location)}` : ''}${it.kind === 'event' ? ' · Google Agenda' : ''}${it.checked ? ' · ✓ fait' : ''}</div></span>
      ${avatars(it.member_ids)}</div>`);
    n.onclick = async () => {
      if (it.kind === 'routine') {
        const r = (await api('GET', '/routines')).find((x) => x.id === it.id);
        if (r && await editRoutine(r)) refresh();
      } else if (it.kind === 'task') {
        const t = allTasks.find((x) => x.id === it.id);
        if (t && await editTask(t)) refresh();
      } else if (it.kind === 'meal') location.hash = `#/repas?d=${dayKey}`;
    };
    return n;
  }

  function fill(sel, items, dayKey, isToday, emptyMsg) {
    const box = view.querySelector(sel);
    box.innerHTML = '';
    const list = items.filter(keep);
    if (!list.length) box.innerHTML = `<div class="empty"><span class="big">🌤️</span>${emptyMsg}</div>`;
    // les créneaux passés sont repliés : on voit tout de suite la suite de la journée
    const past = isToday ? list.filter((it) => isPast(it, nowHM())) : [];
    if (past.length) {
      const fold = el(`<button class="tl-fold" aria-expanded="${showPast}">${showPast ? '▾' : '▸'} ${past.length} créneau${past.length > 1 ? 'x' : ''} passé${past.length > 1 ? 's' : ''}</button>`);
      fold.onclick = () => { showPast = !showPast; draw(); };
      box.appendChild(fold);
      if (showPast) past.forEach((it) => box.appendChild(line(it, dayKey, isToday)));
      if (past.length === list.length) box.appendChild(el('<div class="empty small">✨ Plus rien de prévu aujourd\'hui</div>'));
    }
    list.filter((it) => !past.includes(it)).forEach((it) => box.appendChild(line(it, dayKey, isToday)));
  }

  function draw() {
    view.querySelector('#now-clock').textContent = nowHM();
    fill('#tl-today', agenda[tk].items, tk, true, 'Rien de prévu aujourd\'hui');
    fill('#tl-tomorrow', agenda[addDays(tk, 1)].items, addDays(tk, 1), false, 'Rien de prévu demain');
    const focus = allTasks
      .filter((t) => t.status !== 'done')
      .filter((t) => filter == null || t.member_ids.includes(filter))
      .filter((t) => t.priority === 2 || t.status === 'doing' || (t.due_date && t.due_date <= addDays(tk, 2)))
      .sort((a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || b.priority - a.priority);
    const box = view.querySelector('#focus');
    box.innerHTML = '';
    if (!focus.length) box.innerHTML = '<div class="empty"><span class="big">🎉</span>Rien d\'urgent</div>';
    for (const t of focus.slice(0, 8)) {
      const late = t.due_date && t.due_date < tk;
      const badge = !t.due_date ? '' : late ? '<span class="badge late">en retard</span>'
        : t.due_date === tk ? '<span class="badge today">aujourd\'hui</span>' : `<span class="badge">${esc(fmtDay(t.due_date, { weekday: 'short', day: 'numeric' }))}</span>`;
      const n = el(`<div class="tl-item clickable" style="--c:${t.priority === 2 ? 'var(--danger)' : itemColor(t)}">
        <span class="emo">${esc(t.icon)}</span><span class="title">${esc(t.title)}<div class="sub">${t.status === 'doing' ? `⏳ en cours${badge ? ' · ' : ''}` : ''}${badge}</div></span>
        ${avatars(t.member_ids)}<button class="tick-btn" title="Marquer comme fait" aria-label="Marquer « ${esc(t.title)} » comme fait">✓</button></div>`);
      n.querySelector('button').onclick = (e) => { e.stopPropagation(); e.currentTarget.disabled = true; completeTask(t, refresh); };
      n.onclick = async () => { if (await editTask(t)) refresh(); };
      box.appendChild(n);
    }
  }
  draw();

  // Bandeau santé : quelqu'un est malade (saisie dans les dernières 24 h)
  const hb = view.querySelector('#health-banner');
  for (const m of sick) {
    const hm = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    const temp = m.temp != null ? `<b>${String(m.temp.toFixed(1)).replace('.', ',')} °C</b> à ${hm(m.temp_at)}` : '';
    const meds = m.meds.map((x) => (x.ready ? `${esc(x.name)} possible` : `${esc(x.name)} dès ${hm(x.next)}`)).join(' · ');
    const b = el(`<a class="banner health-banner" href="#/sante?m=${m.id}" style="--c:${esc(m.color)}"><span class="emo">${esc(m.avatar)}</span>
      <div style="flex:1;min-width:0"><b>${esc(m.name)}</b> ${temp ? `· 🌡️ ${temp}` : ''}<div class="small muted">${meds ? `💊 ${meds}` : 'Suivi santé en cours'}</div></div>
      <span class="btn small">Voir ›</span></a>`);
    hb.appendChild(b);
  }

  // Traitements du jour et cycle (module Santé)
  todayCard(view.querySelector('#care-banner'));
  activityStrip(view.querySelector('#activity-strip'));
  nutritionStrip(view.querySelector('#nutrition-strip'));

  // Repas du moment (module Repas) — seulement s'ils ne sont pas déjà dans le programme
  const inAgenda = agenda[tk].items.some((i) => i.kind === 'meal');
  if (meals.length && !inAgenda) {
    view.querySelector('#meal-banner').appendChild(el(`<a class="banner meal-banner" href="#/repas"><span class="emo">🍽️</span>
      <div class="mb" style="flex:1;min-width:0">${meals.map((m) => `<span><span class="small muted">${esc(m.label)}</span> <b>${esc(m.emoji)} ${esc(m.title)}</b></span>`).join('')}</div>
      <span class="btn small">Menus ›</span></a>`));
  }

  // Bandeau notifications
  if (pushSupported()) {
    const sub = await currentSubscription().catch(() => null);
    if (!sub && Notification.permission !== 'denied') {
      const b = el(`<div class="banner"><span class="emo">🔔</span><div style="flex:1"><b>Recevoir les rappels sur ce téléphone ?</b>
        <div class="small muted">Douche, judo, départ école… une notification à l'heure prévue.</div></div><button class="btn primary">Activer</button></div>`);
      b.querySelector('button').onclick = async () => { await guard(subscribe); toast('Notifications activées 🔔'); b.remove(); };
      view.querySelector('#push-banner').appendChild(b);
    }
  }

  const timer = setInterval(draw, 60000);
  // appli laissée ouverte en arrière-plan : on repart sur des données fraîches (et sur le bon jour)
  const onVis = () => {
    if (document.visibilityState !== 'visible' || document.querySelector('.modal-back')) return;
    if (todayKey() !== tk) window.dispatchEvent(new Event('hashchange')); else refresh().catch(() => {});
  };
  document.addEventListener('visibilitychange', onVis);
  return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); };
}
