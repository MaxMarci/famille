import { api, el, esc, avatars, itemColor, todayKey, addDays, mondayOf, fmtDay, fromKey, memberFilter } from '../core.js';
import { editRoutine, editTask } from '../editors.js';

let weekStart = null;
let filter = null;
let selDay = null;
let mode = 'semaine';

export default async function planning(view) {
  weekStart = weekStart || mondayOf(todayKey());
  selDay = selDay || todayKey();

  view.innerHTML = `
    <div class="page-head">
      <div><h1>🗓️ Emploi du temps</h1><div class="muted hint">Les routines de la semaine type, les agendas Google et les échéances.</div></div>
      <div class="actions">
        <div class="chips"><button class="chip" data-mode="semaine">Semaine</button><button class="chip" data-mode="liste">Routines</button></div>
        <button class="btn primary" id="add">＋ Routine</button>
      </div>
    </div>
    <div id="filter" style="margin-bottom:14px"></div>
    <div id="content"></div>`;

  view.querySelector('#filter').appendChild(memberFilter(filter, (id) => { filter = id; draw(); }));
  view.querySelector('#add').onclick = async () => { if (await editRoutine()) draw(); };
  view.querySelectorAll('[data-mode]').forEach((b) => {
    b.classList.toggle('on', b.dataset.mode === mode);
    b.onclick = () => { mode = b.dataset.mode; view.querySelectorAll('[data-mode]').forEach((x) => x.classList.toggle('on', x === b)); draw(); };
  });

  const keep = (it) => filter == null || (it.member_ids || []).includes(filter) || !(it.member_ids || []).length;
  const content = view.querySelector('#content');

  async function draw() {
    if (mode === 'liste') return drawList();
    const end = addDays(weekStart, 6);
    const [agenda, routines, tasks] = await Promise.all([
      api('GET', `/agenda?from=${weekStart}&to=${end}`), api('GET', '/routines'), api('GET', '/tasks'),
    ]);
    const tk = todayKey();
    content.innerHTML = `
      <div class="wk-bar">
        <button class="btn small" data-nav="-7" aria-label="Semaine précédente">◀</button>
        <b>Semaine du ${esc(fmtDay(weekStart, { day: 'numeric', month: 'short' }))}</b>
        <button class="btn small" data-nav="7" aria-label="Semaine suivante">▶</button>
        <button class="btn small ghost" data-nav="0">Aujourd'hui</button>
      </div>
      <div class="week-tabs"></div>
      <div class="week"></div>`;
    content.querySelectorAll('[data-nav]').forEach((b) => {
      b.onclick = () => {
        const n = Number(b.dataset.nav);
        weekStart = n === 0 ? mondayOf(tk) : addDays(weekStart, n);
        selDay = n === 0 ? tk : weekStart;
        draw();
      };
    });
    if (selDay < weekStart || selDay > end) selDay = weekStart;
    const week = content.querySelector('.week');
    const tabs = content.querySelector('.week-tabs');
    for (let i = 0; i < 7; i++) {
      const k = addDays(weekStart, i);
      const day = agenda[k];
      const tab = el(`<button class="wk-day ${k === selDay ? 'on' : ''} ${k === tk ? 'today' : ''}" aria-label="${esc(fmtDay(k))}">${esc(fmtDay(k, { weekday: 'short' }).replace('.', ''))}<b>${fromKey(k).getDate()}</b></button>`);
      tab.onclick = () => {
        selDay = k;
        tabs.querySelectorAll('.wk-day').forEach((x) => x.classList.toggle('on', x === tab));
        week.querySelectorAll('.day-col').forEach((x) => x.classList.toggle('sel', x === col));
      };
      tabs.appendChild(tab);
      const col = el(`<div class="day-col ${k === tk ? 'is-today' : ''} ${day.schoolOff ? 'off' : ''} ${k === selDay ? 'sel' : ''}">
        <h3>${esc(fmtDay(k, { weekday: 'long', day: 'numeric' }))}</h3>${day.holiday ? `<div class="hol">🌴 ${esc(day.holiday)}</div>` : ''}</div>`);
      const items = day.items.filter(keep);
      if (!items.length) col.appendChild(el('<div class="empty small" style="padding:12px 0">—</div>'));
      for (const it of items) {
        const n = el(`<div class="pl-item" style="--c:${itemColor(it)}">
          <b class="pl-time">${it.all_day ? 'Journée' : esc(it.start)}${it.end ? `–${esc(it.end)}` : ''}</b>
          <div>${esc(it.icon)} ${esc(it.title)}</div><div class="pl-who">${avatars(it.member_ids)}</div></div>`);
        n.onclick = async () => {
          let changed = false;
          if (it.kind === 'routine') changed = await editRoutine(routines.find((r) => r.id === it.id));
          else if (it.kind === 'task') changed = await editTask(tasks.find((t) => t.id === it.id));
          else if (it.kind === 'meal') { location.hash = `#/repas?d=${k}`; return; }
          if (changed) draw();
        };
        col.appendChild(n);
      }
      const add = el('<button class="btn small ghost" style="width:100%;margin-top:8px;justify-content:center">＋</button>');
      add.onclick = async () => {
        const dow = fromKey(k).getDay();
        if (await editRoutine(null, { rule: { type: 'weekly', days: [dow] } })) draw();
      };
      col.appendChild(add);
      week.appendChild(col);
    }
  }

  async function drawList() {
    const routines = (await api('GET', '/routines')).filter(keep);
    content.innerHTML = '<div class="card"></div>';
    const card = content.querySelector('.card');
    if (!routines.length) card.innerHTML = '<div class="empty"><span class="big">🗓️</span>Aucune routine</div>';
    for (const r of routines) {
      const n = el(`<div class="routine-row ${r.active ? '' : 'inactive'}">
        <span class="emo">${esc(r.icon)}</span>
        <div style="flex:1;min-width:0"><b>${esc(r.title)}</b>
          <div class="small muted">${esc(r.start_time)}${r.end_time ? `–${esc(r.end_time)}` : ''} · ${esc(r.rule_text)}
          ${r.school_only ? ' · 🏫' : ''}${r.notify ? ` · 🔔${r.notify_before ? ` -${r.notify_before} min` : ''}` : ''}${r.show_on_display ? '' : ' · masqué sur l\'écran'}</div></div>
        ${avatars(r.member_ids)}</div>`);
      n.onclick = async () => { if (await editRoutine(r)) drawList(); };
      card.appendChild(n);
    }
  }

  await draw();
}
