import { el, esc, todayKey, DAYS_SHORT, DAYS_LONG, WEEK_ORDER } from './core.js';

/**
 * Éditeur de règle de récurrence.
 * allowNone : propose « Ne se répète pas » (tâches)
 * Retourne { node, value() } — value() renvoie la règle ou null
 */
export function ruleEditor(rule, { allowNone = false } = {}) {
  let r = rule ? JSON.parse(JSON.stringify(rule)) : (allowNone ? null : { type: 'weekly', days: [1, 2, 3, 4, 5] });
  const node = el('<div class="stack"></div>');
  const typeSel = el(`<select>
    ${allowNone ? '<option value="none">Ne se répète pas</option>' : ''}
    <option value="daily">Tous les jours</option>
    <option value="weekly">Certains jours de la semaine</option>
    <option value="monthly_nth">Certains [lundis…] du mois (1er, 3e…)</option>
    <option value="monthly_day">Un jour fixe du mois (le 15…)</option>
    <option value="every_n_days">Tous les N jours</option>
    ${allowNone ? '' : '<option value="once">Une seule fois</option>'}
  </select>`);
  typeSel.value = r ? r.type : 'none';
  const opts = el('<div class="stack"></div>');
  node.append(el('<label class="field">Répétition</label>'), typeSel, opts);
  node.firstChild.appendChild(typeSel);

  const defaults = {
    daily: () => ({ type: 'daily' }),
    weekly: () => ({ type: 'weekly', days: [new Date().getDay()], interval: 1 }),
    monthly_nth: () => ({ type: 'monthly_nth', weekday: 1, nths: [1] }),
    monthly_day: () => ({ type: 'monthly_day', day: 1 }),
    every_n_days: () => ({ type: 'every_n_days', interval: 2, anchor: todayKey() }),
    once: () => ({ type: 'once', date: todayKey() }),
  };

  typeSel.onchange = () => {
    r = typeSel.value === 'none' ? null : defaults[typeSel.value]();
    render();
  };

  function dayChips(selected, multi, onChange) {
    const wrap = el('<div class="chips"></div>');
    for (const d of WEEK_ORDER) {
      const c = el(`<button type="button" class="chip day ${selected.includes(d) ? 'on' : ''}" title="${DAYS_LONG[d]}">${DAYS_SHORT[d]}</button>`);
      c.onclick = () => {
        if (multi) {
          const i = selected.indexOf(d);
          i >= 0 ? selected.splice(i, 1) : selected.push(d);
        } else { selected.length = 0; selected.push(d); }
        onChange();
      };
      wrap.appendChild(c);
    }
    return wrap;
  }

  function render() {
    opts.innerHTML = '';
    if (!r) return;
    if (r.type === 'weekly') {
      r.days = r.days || [];
      opts.appendChild(dayChips(r.days, true, render));
      const presets = el(`<div class="chips">
        <button type="button" class="chip" data-p="1,2,3,4,5">Lun → Ven</button>
        <button type="button" class="chip" data-p="6,0">Week-end</button>
        <button type="button" class="chip" data-p="0,1,2,3,4,5,6">Tous</button></div>`);
      presets.querySelectorAll('button').forEach((b) => { b.onclick = () => { r.days = b.dataset.p.split(',').map(Number); render(); }; });
      opts.appendChild(presets);
      const iv = el(`<div class="row"><label class="check">Une semaine sur
        <select style="width:auto"><option value="1">1 (chaque semaine)</option><option value="2">2</option><option value="3">3</option><option value="4">4</option></select></label></div>`);
      const ivSel = iv.querySelector('select');
      ivSel.value = String(r.interval || 1);
      const anchor = el(`<label class="field">À partir de la semaine du<input type="date" value="${esc(r.anchor || todayKey())}"></label>`);
      anchor.querySelector('input').onchange = (e) => { r.anchor = e.target.value; };
      ivSel.onchange = () => { r.interval = Number(ivSel.value); if (r.interval > 1 && !r.anchor) r.anchor = todayKey(); render(); };
      opts.appendChild(iv);
      if ((r.interval || 1) > 1) opts.appendChild(anchor);
    }
    if (r.type === 'monthly_nth') {
      const nthWrap = el('<div class="chips"></div>');
      for (const [n, label] of [[1, '1er'], [2, '2e'], [3, '3e'], [4, '4e'], [5, '5e'], [-1, 'Dernier']]) {
        const c = el(`<button type="button" class="chip day ${r.nths.includes(n) ? 'on' : ''}">${label}</button>`);
        c.onclick = () => { const i = r.nths.indexOf(n); i >= 0 ? r.nths.splice(i, 1) : r.nths.push(n); render(); };
        nthWrap.appendChild(c);
      }
      const wd = [r.weekday];
      opts.append(nthWrap, dayChips(wd, false, () => { r.weekday = wd[0]; render(); }));
      opts.appendChild(el(`<p class="muted small" style="margin:0">Ex. : 1er et 3e ${DAYS_LONG[r.weekday]} du mois</p>`));
    }
    if (r.type === 'monthly_day') {
      const f = el(`<label class="field">Jour du mois<input type="number" min="1" max="31" value="${r.day}"></label>`);
      f.querySelector('input').oninput = (e) => { r.day = Number(e.target.value); };
      opts.appendChild(f);
    }
    if (r.type === 'every_n_days') {
      const f = el(`<div class="row"><label class="field" style="flex:1">Tous les … jours<input type="number" min="1" max="365" value="${r.interval}"></label>
        <label class="field" style="flex:1">À partir du<input type="date" value="${esc(r.anchor)}"></label></div>`);
      const [n, a] = f.querySelectorAll('input');
      n.oninput = () => { r.interval = Number(n.value); };
      a.onchange = () => { r.anchor = a.value; };
      opts.appendChild(f);
    }
    if (r.type === 'once') {
      const f = el(`<label class="field">Date<input type="date" value="${esc(r.date)}"></label>`);
      f.querySelector('input').onchange = (e) => { r.date = e.target.value; };
      opts.appendChild(f);
    }
  }
  render();
  return { node, value: () => r };
}
