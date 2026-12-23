import { api, el, esc, modal, confirmBox, memberPicker, emojiField, toast, undoToast, guard, todayKey, addDays } from './core.js';
import { ruleEditor } from './rule-editor.js';

/** Éditeur de routine (créneau de l'emploi du temps). Résout avec true si modifié. */
export async function editRoutine(routine = null, preset = {}) {
  const r = routine || {
    title: '', icon: '⭐', member_ids: [], start_time: preset.start_time || '18:00', end_time: '',
    rule: preset.rule || { type: 'weekly', days: [1, 2, 3, 4, 5] },
    school_only: false, notify: false, notify_before: 10, show_on_display: true, active: true,
  };
  const body = el('<div class="stack" style="gap:14px"></div>');
  const title = el(`<label class="field">Intitulé<input type="text" data-enter enterkeyhint="done" maxlength="120" placeholder="Ex. : Devoirs, À la douche, Judo…" value="${esc(r.title)}"></label>`);
  const emoji = emojiField(r.icon, title);
  const members = memberPicker(r.member_ids);
  const times = el(`<div class="row">
    <label class="field" style="flex:1">Début<input type="time" value="${esc(r.start_time)}"></label>
    <label class="field" style="flex:1">Fin (optionnel)<input type="time" value="${esc(r.end_time || '')}"></label></div>`);
  const rule = ruleEditor(r.rule);
  const flags = el(`<div class="stack">
    <label class="check"><input type="checkbox" data-k="school_only" ${r.school_only ? 'checked' : ''}> 🏫 Seulement en période scolaire (masqué pendant les vacances et jours fériés)</label>
    <label class="check"><input type="checkbox" data-k="show_on_display" ${r.show_on_display ? 'checked' : ''}> 📺 Afficher sur l'écran de la maison</label>
    <div class="row"><label class="check"><input type="checkbox" data-k="notify" ${r.notify ? 'checked' : ''}> 🔔 Notification</label>
      <select data-k="notify_before" style="width:auto">
        ${[0, 5, 10, 15, 30, 45, 60].map((m) => `<option value="${m}" ${Number(r.notify_before) === m ? 'selected' : ''}>${m ? `${m} min avant` : 'à l\'heure'}</option>`).join('')}
      </select></div>
    <label class="check"><input type="checkbox" data-k="active" ${r.active ? 'checked' : ''}> Routine active</label></div>`);

  body.append(
    emoji.node,
    el('<label class="field">Pour qui ?</label>'), members.node,
    times, rule.node, flags);

  const collect = () => {
    const [start, end] = times.querySelectorAll('input');
    const f = (k) => flags.querySelector(`[data-k=${k}]`);
    return {
      title: title.querySelector('input').value,
      icon: emoji.value(),
      member_ids: members.value(),
      start_time: start.value,
      end_time: end.value || null,
      rule: rule.value(),
      school_only: f('school_only').checked,
      show_on_display: f('show_on_display').checked,
      notify: f('notify').checked,
      notify_before: Number(f('notify_before').value),
      active: f('active').checked,
    };
  };

  const actions = [];
  if (routine) {
    actions.push({ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
      if (!(await confirmBox(`Supprimer « ${routine.title} » ?`))) return false;
      await api('DELETE', `/routines/${routine.id}`);
      toast('Routine supprimée');
    } });
    actions.push({ label: 'Dupliquer', onClick: async () => {
      await api('POST', '/routines', { ...collect(), title: `${collect().title} (copie)` });
      toast('Routine dupliquée');
    } });
  }
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const data = collect();
    if (routine) await api('PUT', `/routines/${routine.id}`, data);
    else await api('POST', '/routines', data);
    toast('Enregistré ✓');
  } });
  const start = JSON.stringify(collect());
  return modal({ title: routine ? 'Modifier la routine' : 'Nouvelle routine', body, actions, isDirty: () => JSON.stringify(collect()) !== start });
}

/** Termine une tâche en un geste, avec « Annuler » (retire aussi l'occurrence suivante créée). */
export async function completeTask(t, refresh) {
  const r = await guard(() => api('PUT', `/tasks/${t.id}`, { ...t, status: 'done' }));
  await refresh();
  undoToast(t.recurrence ? 'Bravo ! Prochaine prévue 🔁' : 'Bravo ! 🎉', () => guard(async () => {
    if (r.next_id) await api('DELETE', `/tasks/${r.next_id}`);
    await api('PUT', `/tasks/${t.id}`, t);
    await refresh();
  }));
}

/** Éditeur de tâche (Kanban). */
export async function editTask(task = null, preset = {}) {
  const t = task || {
    title: preset.title || '', notes: '', icon: '📌', status: preset.status || 'todo', member_ids: [], priority: 1,
    due_date: preset.due_date || '', due_time: '', recurrence: null, checklist: [], show_on_display: true, notify: false,
  };
  const body = el('<div class="stack" style="gap:14px"></div>');
  const title = el(`<label class="field">Tâche<input type="text" data-enter enterkeyhint="done" maxlength="160" value="${esc(t.title)}" placeholder="Ex. : Prendre RDV dentiste"></label>`);
  const emoji = emojiField(t.icon, title);
  const members = memberPicker(t.member_ids);
  const row = el(`<div class="row">
    <label class="field" style="flex:1">Colonne<select data-k="status">
      <option value="todo">📝 À faire</option><option value="doing">⏳ En cours</option><option value="done">✅ Terminé</option></select></label>
    <label class="field" style="flex:1">Priorité<select data-k="priority">
      <option value="0">Basse</option><option value="1">Normale</option><option value="2">🔥 Haute</option></select></label></div>`);
  row.querySelector('[data-k=status]').value = t.status;
  row.querySelector('[data-k=priority]').value = String(t.priority);
  const due = el(`<div class="row">
    <label class="field" style="flex:1">Échéance<input type="date" data-k="due_date" value="${esc(t.due_date || '')}"></label>
    <label class="field" style="flex:1">Heure<input type="time" data-k="due_time" value="${esc(t.due_time || '')}"></label></div>`);
  const quick = el(`<div class="chips">
    <button type="button" class="chip" data-d="0">Aujourd'hui</button><button type="button" class="chip" data-d="1">Demain</button>
    <button type="button" class="chip" data-d="7">Dans 1 semaine</button><button type="button" class="chip" data-d="">Aucune</button></div>`);
  const dueInput = due.querySelector('[data-k=due_date]');
  const quickDate = (b) => (b.dataset.d === '' ? '' : addDays(todayKey(), Number(b.dataset.d)));
  const syncQuick = () => quick.querySelectorAll('button').forEach((b) => b.classList.toggle('on', quickDate(b) === dueInput.value));
  quick.querySelectorAll('button').forEach((b) => { b.onclick = () => { dueInput.value = quickDate(b); syncQuick(); }; });
  dueInput.addEventListener('input', syncQuick);
  syncQuick();
  const rec = ruleEditor(t.recurrence, { allowNone: true });

  // checklist
  const items = (t.checklist || []).map((c) => ({ ...c }));
  const cl = el('<div class="stack"></div>');
  const renderCl = () => {
    cl.innerHTML = '';
    items.forEach((c, i) => {
      const r = el(`<div class="checklist-item"><input type="checkbox" ${c.done ? 'checked' : ''}><input type="text" value="${esc(c.text)}"><button type="button" class="icon-btn">✕</button></div>`);
      const [cb, txt] = r.querySelectorAll('input');
      cb.onchange = () => { c.done = cb.checked; };
      txt.oninput = () => { c.text = txt.value; };
      r.querySelector('button').onclick = () => { items.splice(i, 1); renderCl(); };
      cl.appendChild(r);
    });
    const add = el('<div class="checklist-item"><span style="width:18px;text-align:center">＋</span><input type="text" placeholder="Ajouter un élément…"></div>');
    const inp = add.querySelector('input');
    inp.onkeydown = (e) => { if (e.key === 'Enter' && inp.value.trim()) { e.preventDefault(); items.push({ text: inp.value.trim(), done: false }); renderCl(); cl.querySelector('.checklist-item:last-child input').focus(); } };
    inp.onblur = () => { if (inp.value.trim()) { items.push({ text: inp.value.trim(), done: false }); renderCl(); } };
    cl.appendChild(add);
  };
  renderCl();

  const notes = el(`<label class="field">Notes<textarea maxlength="4000">${esc(t.notes)}</textarea></label>`);
  const flags = el(`<div class="stack">
    <label class="check"><input type="checkbox" data-k="show_on_display" ${t.show_on_display ? 'checked' : ''}> 📺 Afficher sur l'écran le jour J</label>
    <label class="check"><input type="checkbox" data-k="notify" ${t.notify ? 'checked' : ''}> 🔔 Notifier à l'heure d'échéance</label></div>`);

  // l'essentiel d'abord ; le reste est replié pour une nouvelle tâche
  const more = el(`<details class="more-opts" ${task ? 'open' : ''}><summary>Répétition, priorité, liste, notes…</summary><div class="stack" style="gap:14px"></div></details>`);
  more.lastElementChild.append(rec.node, row, el('<label class="field">Liste de contrôle</label>'), cl, notes, flags);
  body.append(emoji.node, el('<label class="field">Pour qui ?</label>'), members.node, quick, due, more);

  const collect = () => ({
    title: title.querySelector('input').value,
    icon: emoji.value(),
    member_ids: members.value(),
    status: row.querySelector('[data-k=status]').value,
    priority: Number(row.querySelector('[data-k=priority]').value),
    due_date: due.querySelector('[data-k=due_date]').value || null,
    due_time: due.querySelector('[data-k=due_time]').value || null,
    recurrence: rec.value(),
    checklist: items.filter((c) => c.text.trim()),
    notes: notes.querySelector('textarea').value,
    show_on_display: flags.querySelector('[data-k=show_on_display]').checked,
    notify: flags.querySelector('[data-k=notify]').checked,
  });

  const actions = [];
  if (task) {
    actions.push({ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
      if (!(await confirmBox(`Supprimer « ${task.title} » ?`))) return false;
      await api('DELETE', `/tasks/${task.id}`);
      toast('Tâche supprimée');
    } });
  }
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const data = collect();
    if (data.recurrence && !data.due_date) data.due_date = todayKey();
    if (task) await api('PUT', `/tasks/${task.id}`, data);
    else await api('POST', '/tasks', data);
    toast(data.status === 'done' && data.recurrence ? 'Terminé ✓ — prochaine occurrence créée' : 'Enregistré ✓');
  } });
  const start = JSON.stringify(collect());
  return modal({ title: task ? 'Modifier la tâche' : 'Nouvelle tâche', body, actions, isDirty: () => JSON.stringify(collect()) !== start });
}
