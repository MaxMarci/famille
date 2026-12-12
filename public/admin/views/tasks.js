/* global Sortable */
import { api, el, esc, avatars, todayKey, fmtDay, memberFilter, guard, toast } from '../core.js';
import { editTask } from '../editors.js';

const COLS = [
  { id: 'todo', label: '📝 À faire' },
  { id: 'doing', label: '⏳ En cours' },
  { id: 'done', label: '✅ Terminé' },
];
let filter = null;

export default async function tasks(view) {
  let list = await api('GET', '/tasks');
  const sortables = [];

  view.innerHTML = `
    <div class="page-head">
      <div><h1>✅ Tâches</h1><div class="muted">Glissez les cartes d'une colonne à l'autre. Les tâches récurrentes se recréent une fois terminées.</div></div>
      <div class="actions"><button class="btn primary" id="add">＋ Nouvelle tâche</button></div>
    </div>
    <div id="filter" style="margin-bottom:14px"></div>
    <div class="kanban"></div>`;
  view.querySelector('#filter').appendChild(memberFilter(filter, (id) => { filter = id; draw(); }));
  view.querySelector('#add').onclick = async () => { if (await editTask()) reload(); };

  async function reload() { list = await api('GET', '/tasks'); draw(); }

  function card(t) {
    const tk = todayKey();
    const done = t.checklist.filter((c) => c.done).length;
    const late = t.status !== 'done' && t.due_date && t.due_date < tk;
    const due = !t.due_date ? '' : `<span class="badge ${late ? 'late' : t.due_date === tk ? 'today' : ''}">📆 ${esc(fmtDay(t.due_date, { weekday: 'short', day: 'numeric', month: 'short' }))}${t.due_time ? ` ${esc(t.due_time)}` : ''}</span>`;
    const n = el(`<div class="kb-card p${t.priority} ${t.status === 'done' ? 'done' : ''}" data-id="${t.id}">
      <div class="t"><span class="emo">${esc(t.icon)}</span><span style="flex:1">${esc(t.title)}</span></div>
      ${t.checklist.length ? `<div class="progress"><i style="width:${Math.round((done / t.checklist.length) * 100)}%"></i></div>` : ''}
      <div class="meta">${due}${t.recurrence ? `<span class="badge" title="${esc(t.recurrence_text)}">🔁 ${esc(t.recurrence_text)}</span>` : ''}
        ${t.checklist.length ? `<span class="badge">☑️ ${done}/${t.checklist.length}</span>` : ''}
        ${t.notes ? '<span class="badge">📝</span>' : ''}<span class="spacer"></span>${avatars(t.member_ids)}</div></div>`);
    n.onclick = async () => { if (await editTask(t)) reload(); };
    return n;
  }

  function draw() {
    sortables.splice(0).forEach((s) => s.destroy());
    const board = view.querySelector('.kanban');
    board.innerHTML = '';
    const visible = list.filter((t) => filter == null || t.member_ids.includes(filter) || !t.member_ids.length);
    for (const c of COLS) {
      const items = visible.filter((t) => t.status === c.id);
      const col = el(`<section class="kb-col"><header>${c.label}<span class="badge">${items.length}</span></header>
        ${c.id === 'todo' ? '<form class="quick-add"><input type="text" placeholder="Ajout rapide…" maxlength="160"><button class="btn primary small">＋</button></form>' : ''}
        <div class="kb-list" data-status="${c.id}"></div></section>`);
      const box = col.querySelector('.kb-list');
      items.forEach((t) => box.appendChild(card(t)));
      if (!items.length) box.appendChild(el('<div class="empty small" data-empty>Déposez une carte ici</div>'));
      const form = col.querySelector('form');
      if (form) {
        form.onsubmit = async (e) => {
          e.preventDefault();
          const input = form.querySelector('input');
          if (!input.value.trim()) return;
          await guard(() => api('POST', '/tasks', { title: input.value.trim(), member_ids: filter ? [filter] : [] }));
          input.value = '';
          reload();
        };
      }
      board.appendChild(col);
      sortables.push(new Sortable(box, {
        group: 'kanban',
        animation: 160,
        delay: 180,
        delayOnTouchOnly: true,
        filter: '[data-empty]',
        onEnd: async (ev) => {
          const touched = new Set([ev.from, ev.to]);
          try {
            for (const lst of touched) {
              const ids = [...lst.querySelectorAll('.kb-card')].map((x) => Number(x.dataset.id));
              list = await api('POST', '/tasks/move', { status: lst.dataset.status, ids });
            }
            if (ev.from !== ev.to && ev.to.dataset.status === 'done') {
              const t = list.find((x) => x.id === Number(ev.item.dataset.id));
              toast(t && t.recurrence ? 'Bravo ! Prochaine occurrence planifiée 🔁' : 'Bravo ! 🎉');
            }
          } catch (e) { toast(e.message, true); }
          await reload();
        },
      }));
    }
  }
  draw();
  return () => sortables.forEach((s) => s.destroy());
}
