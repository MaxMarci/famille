// 💪 Suivi — pas, séance de sport du jour, consommation d'alcool, temps dehors (outdoor.js)
import { api, state, el, esc, modal, toast, confirmBox, todayKey, addDays, fromKey, mondayOf } from '../core.js';
import { outdoorCard, openPoll, openAdd, pollBanner, fmtMin, dayTotal } from './outdoor.js';

// Unité = verre standard = 10 g d'alcool pur → volume (ml) × degré × 0,8 / 10
const DRINKS = [
  { id: 'demi', icon: '🍺', label: 'Demi', hint: '25 cl', units: 1 },
  { id: 'pinte', icon: '🍺', label: 'Pinte', hint: '50 cl', units: 2 },
  { id: 'vin', icon: '🍷', label: 'Verre de vin', hint: '12 cl', units: 1 },
  { id: 'bulles', icon: '🥂', label: 'Champagne', hint: '12 cl', units: 1 },
  { id: 'fort', icon: '🥃', label: 'Alcool fort', hint: '3 cl', units: 1 },
  { id: 'apero', icon: '🍸', label: 'Apéritif', hint: '6 cl', units: 1 },
  { id: 'cocktail', icon: '🍹', label: 'Cocktail', hint: 'environ', units: 2 },
  { id: 'forte', icon: '🍻', label: 'Bière forte', hint: '33 cl, 8°', units: 2 },
];
const SPORT_MIN = [15, 30, 45, 60, 90];

const S = {
  data: null,
  day: null,
  member: null,
  range: Number(localStorage.getItem('act_range')) || 7,
};

const fmtInt = (n) => Math.round(n || 0).toLocaleString('fr-FR');
const fmtU = (n) => String(Math.round((n || 0) * 10) / 10).replace('.', ',');
const plural = (n, w) => `${w}${n >= 2 ? 's' : ''}`;
function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 1) return 'à l\'instant';
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h`;
  return `il y a ${Math.floor(h / 24)} j`;
}
function dayLabel(k) {
  const t = todayKey();
  if (k === t) return 'Aujourd\'hui';
  if (k === addDays(t, -1)) return 'Hier';
  return fromKey(k).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'short' });
}

const prof = (id) => S.data.profiles.find((p) => p.member_id === id);
const find = (list, id, d) => S.data[list].find((r) => r.member_id === id && r.day === d);
const anyOn = (p) => p && (p.outdoor_on || p.steps_on || p.sport_on || (p.alcohol_on && !p.alcohol_hidden));
const alcoholVisible = (p, m) => p.alcohol_on && !p.alcohol_hidden && m.role === 'parent';

async function load() {
  S.data = await api('GET', `/activity/state?days=${Math.max(35, S.range + 7)}`);
  return S.data;
}
async function put(path, body) {
  S.data = await api('PUT', `/activity/${path}`, body);
}

// ------------------------------------------------------------------ petits graphiques SVG
function ring(value, goal, color) {
  const r = 52; const c = 2 * Math.PI * r;
  const pct = goal ? Math.min(1, value / goal) : 0;
  return `<svg viewBox="0 0 120 120" class="act-ring" aria-hidden="true">
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="var(--bg3)" stroke-width="11"/>
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="${color}" stroke-width="11" stroke-linecap="round"
      stroke-dasharray="${(c * pct).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 60 60)"/>
  </svg>`;
}

/** Barres sur N jours. values: [{day, v, cls}] ; goal: ligne horizontale */
function bars(values, { goal = null, max = null, fmt = fmtInt } = {}) {
  const W = 300; const Hh = 70; const n = values.length;
  const top = Math.max(max || 0, goal || 0, ...values.map((x) => x.v || 0)) || 1;
  const bw = W / n;
  const today = todayKey();
  const rects = values.map((x, i) => {
    const h = x.v ? Math.max(3, (x.v / top) * Hh) : 0;
    const y = Hh - h;
    const lbl = n <= 7 ? `<text x="${i * bw + bw / 2}" y="${Hh + 13}" text-anchor="middle" class="${x.day === S.day ? 'sel' : ''}">${'DLMMJVS'[fromKey(x.day).getDay()]}</text>` : '';
    const empty = x.v == null ? `<rect x="${i * bw + bw * 0.42}" y="${Hh - 3}" width="${bw * 0.16}" height="3" rx="1.5" class="none"/>` : '';
    return `<g data-day="${x.day}" class="bar ${x.day === S.day ? 'sel' : ''} ${x.day > today ? 'future' : ''}">
      <rect x="${i * bw}" y="0" width="${bw}" height="${Hh + 16}" fill="transparent"/>
      ${h ? `<rect x="${i * bw + bw * 0.18}" y="${y}" width="${bw * 0.64}" height="${h}" rx="${Math.min(4, bw * 0.2)}" class="${x.cls || ''}"><title>${esc(dayLabel(x.day))} : ${fmt(x.v)}</title></rect>` : empty}
      ${lbl}</g>`;
  }).join('');
  const g = goal ? `<line x1="0" x2="${W}" y1="${Hh - (goal / top) * Hh}" y2="${Hh - (goal / top) * Hh}" class="goal"/>` : '';
  return `<svg viewBox="0 0 ${W} ${Hh + 16}" class="act-bars" preserveAspectRatio="none">${g}${rects}</svg>`;
}
function rangeDays() {
  const end = S.day > addDays(todayKey(), -Math.floor(S.range / 2)) ? todayKey() : addDays(S.day, Math.floor(S.range / 2));
  return Array.from({ length: S.range }, (_, i) => addDays(end, i - S.range + 1));
}
function weekDays(k) { const mon = mondayOf(k); return Array.from({ length: 7 }, (_, i) => addDays(mon, i)); }

// ------------------------------------------------------------------ cartes
function stepsCard(m, p) {
  const row = find('steps', m.id, S.day);
  const v = row ? row.steps : 0;
  const days = rangeDays();
  const vals = days.map((d) => { const r = find('steps', m.id, d); return { day: d, v: r ? r.steps : null, cls: r && r.steps >= p.steps_goal ? 'ok' : '' }; });
  const known = vals.filter((x) => x.v != null && x.day <= todayKey());
  const avg = known.length ? known.reduce((s, x) => s + x.v, 0) / known.length : 0;
  const hit = known.filter((x) => x.v >= p.steps_goal).length;
  let src = '<span class="muted">Pas encore de données</span>';
  if (row) src = row.source === 'manual' ? '✏️ saisi à la main' : `🔄 auto · ${esc(ago(row.updated_at))}`;
  else if (p.hook_last_at) src = `<span class="muted">🔄 dernière synchro ${esc(ago(p.hook_last_at))}</span>`;
  const done = v >= p.steps_goal;
  const card = el(`<section class="card act-card">
    <div class="row act-title"><h2>👣 Pas</h2><span class="spacer"></span>
      <button class="btn small" data-edit>✏️ Saisir</button></div>
    <div class="act-ring-wrap" data-edit>
      ${ring(v, p.steps_goal, done ? 'var(--ok)' : m.color)}
      <div class="act-ring-txt"><b>${fmtInt(v)}</b><span class="muted small">/ ${fmtInt(p.steps_goal)}</span>${done ? '<span class="act-goal">🎉 Objectif</span>' : ''}</div>
    </div>
    <div class="center small">${src}</div>
    ${bars(vals, { goal: p.steps_goal })}
    <div class="row small muted act-foot"><span>Moyenne ${fmtInt(avg)} / jour</span><span class="spacer"></span><span>🎯 ${hit}/${known.length} jour${known.length > 1 ? 's' : ''}</span></div>
  </section>`);
  card.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => editSteps(m, row); });
  bindBars(card);
  return card;
}

async function editSteps(m, row) {
  const body = el(`<div class="stack">
    <label class="field">Nombre de pas — ${esc(dayLabel(S.day).toLowerCase())}
      <input type="number" inputmode="numeric" min="0" max="200000" step="1" value="${row ? row.steps : ''}" placeholder="ex. 8500"></label>
    <p class="muted small" style="margin:0">Une saisie à la main remplace l'import automatique pour ce jour-là.</p></div>`);
  const input = body.querySelector('input');
  setTimeout(() => input.focus(), 50);
  const actions = [{ label: 'Annuler', value: null }];
  if (row && row.source === 'manual') {
    actions.push({ label: '🔄 Revenir à l\'auto', onClick: async () => { await put('steps', { member_id: m.id, day: S.day, steps: null }); } });
  }
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    if (input.value === '') return false;
    await put('steps', { member_id: m.id, day: S.day, steps: Number(input.value) });
  } });
  if (await modal({ title: `👣 Pas de ${m.name}`, body, actions })) draw();
}

function sportCard(m, p) {
  const row = find('sport', m.id, S.day);
  const kinds = S.data.kinds;
  const kind = row && kinds.find((k) => k.id === row.kind);
  const week = weekDays(S.day);
  const count = week.filter((d) => find('sport', m.id, d)).length;
  // semaines d'affilée avec l'objectif atteint (semaine en cours comprise si déjà atteinte)
  let streak = 0;
  for (let w = 0; w < 6; w++) {
    const mon = addDays(mondayOf(todayKey()), -7 * w);
    const n = weekDays(mon).filter((d) => find('sport', m.id, d)).length;
    if (n >= p.sport_goal_week) streak++; else if (w > 0) break;
  }
  const days = rangeDays();
  const card = el(`<section class="card act-card">
    <div class="row act-title"><h2>💪 Séance de sport</h2><span class="spacer"></span>
      <span class="badge ${count >= p.sport_goal_week ? 'ok' : 'accent'}">${count} / ${p.sport_goal_week} cette semaine</span></div>
    ${row ? `<button class="act-big done" data-toggle>
        <span class="emo">${kind ? kind.icon : '✅'}</span>
        <span><b>Séance faite</b><br><span class="small">${esc([kind && kind.label, row.minutes && `${row.minutes} min`, row.note].filter(Boolean).join(' · ') || 'Touchez pour préciser')}</span></span>
      </button>`
    : `<button class="act-big" data-toggle style="--c:${m.color}"><span class="emo">🏁</span><span><b>Valider la séance</b><br><span class="small muted">${esc(dayLabel(S.day))}</span></span></button>`}
    <div class="act-details ${row && S.openSport === `${m.id}|${S.day}` ? '' : 'hidden'}">
      <div class="chips act-kinds">${kinds.map((k) => `<button class="chip ${row && row.kind === k.id ? 'on' : ''}" data-kind="${k.id}"><span class="av">${k.icon}</span>${esc(k.label)}</button>`).join('')}</div>
      <div class="chips">${SPORT_MIN.map((n) => `<button class="chip day ${row && row.minutes === n ? 'on' : ''}" data-min="${n}">${n} min</button>`).join('')}
        <button class="chip day" data-min="other">⏱️ …</button></div>
      <div class="row"><span class="spacer"></span><button class="btn small danger" data-undo>Annuler la séance</button></div>
    </div>
    <div class="act-week">${week.map((d) => {
      const s = find('sport', m.id, d);
      return `<button data-day="${d}" class="${s ? 'on' : ''} ${d === S.day ? 'sel' : ''} ${d > todayKey() ? 'future' : ''}" style="--c:${m.color}">
        <span class="small">${'DLMMJVS'[fromKey(d).getDay()]}</span><span>${s ? (kinds.find((k) => k.id === s.kind)?.icon || '✓') : ''}</span></button>`;
    }).join('')}</div>
    ${S.range > 7 ? bars(days.map((d) => ({ day: d, v: find('sport', m.id, d) ? (find('sport', m.id, d).minutes || 30) : null, cls: 'ok' })), { fmt: (v) => `${v} min` }) : ''}
    <div class="row small muted act-foot">${streak >= 2 ? `<span>🔥 ${streak} semaines d'affilée</span>` : '<span>Objectif : ' + p.sport_goal_week + ' séance' + (p.sport_goal_week > 1 ? 's' : '') + ' / semaine</span>'}</div>
  </section>`);

  const save = async (patch) => {
    await put('sport', { member_id: m.id, day: S.day, kind: row?.kind, minutes: row?.minutes, note: row?.note, ...patch });
    draw();
  };
  card.querySelector('[data-toggle]').onclick = async () => {
    if (!row) { S.openSport = `${m.id}|${S.day}`; await save({ done: true }); toast('💪 Séance validée !'); celebrate(); return; }
    const det = card.querySelector('.act-details');
    S.openSport = det.classList.toggle('hidden') ? null : `${m.id}|${S.day}`;
  };
  card.querySelectorAll('[data-kind]').forEach((b) => { b.onclick = () => save({ kind: row && row.kind === b.dataset.kind ? null : b.dataset.kind }); });
  card.querySelectorAll('[data-min]').forEach((b) => {
    b.onclick = async () => {
      let n = b.dataset.min;
      if (n === 'other') {
        const v = prompt('Durée de la séance (minutes)', row?.minutes || '');
        if (v == null) return;
        n = Number(v) || null;
      } else n = Number(n);
      save({ minutes: row && row.minutes === n ? null : n });
    };
  });
  card.querySelector('[data-undo]').onclick = async () => {
    if (await confirmBox('Annuler la séance de ce jour ?', 'Annuler la séance')) { await put('sport', { member_id: m.id, day: S.day, done: false }); draw(); }
  };
  card.querySelectorAll('.act-week [data-day]').forEach((b) => { b.onclick = () => { if (b.dataset.day <= todayKey()) { S.day = b.dataset.day; draw(); } }; });
  bindBars(card);
  return card;
}

function alcoholCard(m, p) {
  const row = find('alcohol', m.id, S.day);
  const units = row ? row.units : 0;
  const drinks = row ? row.drinks : [];
  const week = weekDays(S.day);
  const wRows = week.map((d) => find('alcohol', m.id, d));
  const wUnits = wRows.reduce((s, r) => s + (r ? r.units : 0), 0);
  const elapsed = week.filter((d) => d <= todayKey()).length;
  const dry = week.filter((d, i) => d <= todayKey() && (!wRows[i] || wRows[i].units === 0)).length;
  const over = (u) => p.alcohol_day_max && u > p.alcohol_day_max;
  const days = rangeDays();
  const vals = days.map((d) => { const r = find('alcohol', m.id, d); return { day: d, v: r ? r.units : null, cls: r && over(r.units) ? 'warn' : 'soft' }; });
  const level = !row ? 'none' : units === 0 ? 'dry' : over(units) ? 'over' : 'some';
  const card = el(`<section class="card act-card">
    <div class="row act-title"><h2>🍷 Alcool</h2><span class="spacer"></span>
      ${p.alcohol_private ? '<span class="badge" title="Visible par toi seul">🔒 Privé</span>' : ''}</div>
    <div class="act-counter ${level}">
      <button class="act-step" data-delta="-1" ${units <= 0 ? 'disabled' : ''} aria-label="Moins une unité">−</button>
      <div class="act-count"><b>${row ? fmtU(units) : '–'}</b><span class="small muted">${row ? (units === 0 ? 'jour sans 👍' : plural(units, 'unité')) : 'pas encore noté'}</span></div>
      <button class="act-step" data-delta="1" aria-label="Plus une unité">＋</button>
    </div>
    <div class="act-drinks">${DRINKS.map((d) => `<button data-drink="${d.id}" title="${esc(d.hint)}"><span class="emo">${d.icon}</span><span class="small"><b>${esc(d.label)}</b><br><span class="muted">${d.units} u · ${esc(d.hint)}</span></span></button>`).join('')}
      <button data-drink="custom"><span class="emo">🧮</span><span class="small"><b>Autre</b><br><span class="muted">volume + degré</span></span></button></div>
    ${drinks.length ? `<div class="chips act-list">${drinks.map((d, i) => `<button class="chip" data-rm="${i}">${esc(d.label)} · ${fmtU(d.units)} u ✕</button>`).join('')}</div>` : ''}
    <div class="row">${!row || units > 0 ? '<button class="btn small" data-dry>🚫 Rien aujourd\'hui</button>' : ''}<span class="spacer"></span>
      ${row ? '<button class="btn small ghost" data-clear>Effacer</button>' : ''}</div>
    ${bars(vals, { goal: p.alcohol_day_max || null, max: 3, fmt: (v) => `${fmtU(v)} u` })}
    <div class="row small act-foot"><span class="${p.alcohol_week_max && wUnits > p.alcohol_week_max ? 'warn-txt' : 'muted'}">Semaine : ${fmtU(wUnits)}${p.alcohol_week_max ? ` / ${fmtU(p.alcohol_week_max)}` : ''} ${plural(wUnits, 'unité')}</span>
      <span class="spacer"></span><span class="muted">${dry}/${elapsed} jour${elapsed > 1 ? 's' : ''} sans</span></div>
    <details class="small muted"><summary>Repères</summary>1 unité = 1 verre standard = 10 g d'alcool pur.
      Repères Santé publique France : pas plus de 2 verres par jour, 10 par semaine, et des jours sans dans la semaine.</details>
  </section>`);

  const save = async (list, explicitUnits) => {
    const u = explicitUnits != null ? explicitUnits : list.reduce((s, d) => s + d.units, 0);
    await put('alcohol', { member_id: m.id, day: S.day, units: u, drinks: explicitUnits != null ? [] : list });
    draw();
  };
  const base = () => (drinks.length || !row || row.units === 0 ? [...drinks] : [{ label: 'Unités', units: row.units }]);
  card.querySelectorAll('[data-delta]').forEach((b) => {
    b.onclick = () => {
      const list = base();
      if (Number(b.dataset.delta) > 0) list.push({ label: 'Unité', units: 1 });
      else {
        // retire 1 unité : la dernière boisson d'une unité, sinon on décrémente la dernière
        const last = list[list.length - 1];
        if (!last) return;
        if (last.units <= 1) list.pop(); else last.units = Math.round((last.units - 1) * 10) / 10;
      }
      save(list);
    };
  });
  card.querySelectorAll('[data-drink]').forEach((b) => {
    b.onclick = async () => {
      let d = DRINKS.find((x) => x.id === b.dataset.drink);
      if (!d) d = await customDrink();
      if (!d) return;
      save([...base(), { label: `${d.icon} ${d.label}`, units: d.units }]);
    };
  });
  card.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { const list = [...drinks]; list.splice(Number(b.dataset.rm), 1); save(list); }; });
  card.querySelector('[data-dry]')?.addEventListener('click', () => save([], 0));
  card.querySelector('[data-clear]')?.addEventListener('click', async () => { await put('alcohol', { member_id: m.id, day: S.day, units: null }); draw(); });
  bindBars(card);
  return card;
}

async function customDrink() {
  const body = el(`<div class="stack">
    <div class="grid" style="grid-template-columns:1fr 1fr;gap:10px">
      <label class="field">Volume (cl)<input type="number" inputmode="decimal" min="1" max="100" value="33" data-v></label>
      <label class="field">Degré (%)<input type="number" inputmode="decimal" min="0.5" max="80" step="0.5" value="6" data-a></label></div>
    <label class="field">Nom (facultatif)<input type="text" maxlength="30" placeholder="ex. IPA" data-n></label>
    <div class="center"><b data-out></b></div></div>`);
  const calc = () => {
    const v = Number(body.querySelector('[data-v]').value.replace(',', '.')) || 0;
    const a = Number(body.querySelector('[data-a]').value.replace(',', '.')) || 0;
    return Math.round(v * 10 * (a / 100) * 0.8 / 10 * 10) / 10;
  };
  const upd = () => { body.querySelector('[data-out]').textContent = `= ${fmtU(calc())} ${plural(calc(), 'unité')}`; };
  body.querySelectorAll('input').forEach((i) => { i.oninput = upd; });
  upd();
  const ok = await modal({ title: '🧮 Autre boisson', body, actions: [{ label: 'Annuler', value: null }, { label: 'Ajouter', cls: 'primary', value: true }] });
  if (!ok || !calc()) return null;
  const v = body.querySelector('[data-v]').value; const a = body.querySelector('[data-a]').value;
  return { icon: '🍶', label: body.querySelector('[data-n]').value.trim() || `${v} cl à ${a} %`, units: calc() };
}

function bindBars(card) {
  card.querySelectorAll('.act-bars .bar').forEach((g) => {
    g.onclick = () => { if (g.dataset.day <= todayKey()) { S.day = g.dataset.day; draw(); } };
  });
}

function celebrate() {
  const box = el('<div class="act-confetti" aria-hidden="true"></div>');
  for (let i = 0; i < 18; i++) {
    const s = el(`<span>${['⭐', '💪', '🎉', '✨'][i % 4]}</span>`);
    s.style.left = `${5 + Math.random() * 90}%`;
    s.style.animationDelay = `${Math.random() * 0.4}s`;
    box.appendChild(s);
  }
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 1800);
}

// ------------------------------------------------------------------ réglages
async function settings(m) {
  const p = prof(m.id);
  const isMe = S.data.me === m.id;
  const adult = m.role === 'parent';
  const hookUrl = `${location.origin}/hook/pas/${p.hook_token}`;
  const last = p.hook_last_at ? `Dernière réception ${ago(p.hook_last_at)}${p.hook_last_info && p.hook_last_info.app ? ` (${p.hook_last_info.app})` : ''}${p.hook_last_info && !p.hook_last_info.ok ? ' — ⚠️ aucun nombre de pas reconnu' : ''}` : 'Rien reçu pour l\'instant';
  const body = el(`<div class="stack act-settings">
    <h3>👣 Pas</h3>
    <label class="row"><input type="checkbox" data-k="steps_on" ${p.steps_on ? 'checked' : ''}> Suivre les pas</label>
    <label class="field">Objectif quotidien<input type="number" min="500" max="50000" step="500" data-k="steps_goal" value="${p.steps_goal}"></label>
    <label class="row"><input type="checkbox" data-k="notify_goal" ${p.notify_goal ? 'checked' : ''}> Notification quand l'objectif est atteint</label>

    <h3>💪 Sport</h3>
    <label class="row"><input type="checkbox" data-k="sport_on" ${p.sport_on ? 'checked' : ''}> Suivre les séances</label>
    <label class="field">Objectif par semaine<input type="number" min="1" max="7" data-k="sport_goal_week" value="${p.sport_goal_week}"></label>

    <h3>🌳 Temps dehors</h3>
    <label class="row"><input type="checkbox" data-k="outdoor_on" ${p.outdoor_on ? 'checked' : ''}> Suivre le temps passé dehors</label>
    <label class="field">Objectif par jour (minutes)<input type="number" min="10" max="720" step="5" data-k="outdoor_goal" value="${p.outdoor_goal}"></label>
    <label class="field">Heure du sondage quotidien, pour toute la famille (vide = pas de sondage)
      <input type="time" data-k="outdoor_poll_time" value="${S.data.outdoor_poll_time || ''}"></label>

    ${adult ? `<h3>🍷 Alcool</h3>
    ${p.alcohol_hidden ? '<p class="muted small">🔒 Suivi privé : seul·e ' + esc(m.name) + ' peut le voir et le régler.</p>' : `
    <label class="row"><input type="checkbox" data-k="alcohol_on" ${p.alcohol_on ? 'checked' : ''}> Suivre la consommation</label>
    <div class="grid" style="grid-template-columns:1fr 1fr;gap:10px">
      <label class="field">Repère / jour<input type="number" min="0" max="10" step="0.5" data-k="alcohol_day_max" value="${p.alcohol_day_max}"></label>
      <label class="field">Repère / semaine<input type="number" min="0" max="50" step="1" data-k="alcohol_week_max" value="${p.alcohol_week_max}"></label></div>
    ${isMe ? `<label class="row"><input type="checkbox" data-k="alcohol_private" ${p.alcohol_private ? 'checked' : ''}> 🔒 Visible par moi seul·e</label>` : ''}`}` : ''}

    <h3>🔔 Rappels</h3>
    <label class="field">Rappel du soir « séance / conso du jour ? » (si rien n'est noté)
      <input type="time" data-k="remind_time" value="${p.remind_time || ''}"></label>
    <label class="row"><input type="checkbox" data-k="weekly_recap" ${p.weekly_recap ? 'checked' : ''}> Bilan de la semaine le dimanche à 20 h</label>
    ${!isMe ? '<p class="muted small" style="margin:0">Les notifications partent sur le téléphone associé à ' + esc(m.name) + ' (Réglages → comptes).</p>' : ''}

    <h3>🔄 Import automatique des pas</h3>
    <p class="small muted" style="margin:0">Adresse personnelle de ${esc(m.name)} (à garder pour soi : elle permet d'écrire ses pas).</p>
    <div class="act-url"><code>${esc(hookUrl)}</code><button class="btn small" data-copy>📋 Copier</button></div>
    <div class="small muted">${esc(last)}</div>
    <details class="small"><summary><b>Comment brancher Zepp Life / Mi Fitness / Google Fit ?</b></summary>
      <ol class="act-howto">
        <li><b>Envoyer les pas vers Health Connect</b> (Android 14+ : Paramètres → Sécurité et confidentialité → Health Connect).<br>
          Zepp Life : Profil → Ajouter des comptes → <i>Health Connect</i> (ou Google Fit, lui-même relié à Health Connect).
          Mi Fitness : Profil → Gestion des données tierces → Health Connect.</li>
        <li><b>Option 1 — Life Dashboard Companion</b> (gratuit, open source, F-Droid / GitHub) : autoriser la lecture des pas,
          choisir l'envoi <i>Webhook</i> et coller l'adresse ci-dessus. Les totaux par jour sont envoyés automatiquement.</li>
        <li><b>Option 2 — Home Assistant</b> (appli compagnon → Capteurs → Health Connect → <i>Steps</i>), puis une automatisation :
<pre>rest_command:
  pas_${esc(m.name.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '') || 'membre')}:
    url: "${esc(hookUrl)}"
    method: post
    content_type: "application/json"
    payload: '{"steps": {{ states("sensor.TELEPHONE_steps") | int(0) }}}'</pre>
          déclenchée à chaque changement du capteur.</li>
        <li><b>Option 3 — HTTP Shortcuts / Tasker</b> : requête POST vers l'adresse, corps <code>{"steps": 8421}</code>
          (facultatif : <code>"date": "2026-11-23"</code>).</li>
        <li><b>iPhone</b> : appli Raccourcis → Automatisation chaque soir → « Rechercher des échantillons de santé : Pas, aujourd'hui »
          → « Calculer statistiques : Somme » → « Obtenir le contenu de l'URL » en POST JSON <code>steps</code>.</li>
      </ol>
      <p class="muted">Une saisie à la main n'est jamais écrasée par l'import. Sans import, la saisie manuelle fonctionne aussi.</p>
    </details>
    <button class="btn small danger" data-regen style="align-self:flex-start">🔁 Générer une nouvelle adresse</button>
  </div>`);

  body.querySelector('[data-copy]').onclick = async () => {
    try { await navigator.clipboard.writeText(hookUrl); toast('Adresse copiée'); } catch { prompt('Adresse à copier', hookUrl); }
  };
  body.querySelector('[data-regen]').onclick = async () => {
    if (!(await confirmBox('L\'ancienne adresse cessera de fonctionner : il faudra mettre à jour l\'appli qui envoie les pas.', 'Nouvelle adresse'))) return;
    S.data = await api('POST', `/activity/profiles/${m.id}/token`);
    toast('Nouvelle adresse générée');
    document.querySelector('.modal-back [data-close]')?.click();
    draw(); settings(m);
  };

  const ok = await modal({ title: `⚙️ Suivi de ${m.avatar} ${m.name}`, body, actions: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const out = {};
    body.querySelectorAll('[data-k]').forEach((i) => { out[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value; });
    S.data = await api('PUT', `/activity/profiles/${m.id}`, out);
  } }] });
  if (ok) draw();
}

// ------------------------------------------------------------------ page
let VIEW = null;
function draw() {
  const view = VIEW;
  if (!view || !S.data) return;
  const t = todayKey();
  if (!S.day || S.day > t) S.day = t;
  const members = state.members.filter((m) => anyOn(prof(m.id)));
  if (!members.some((m) => m.id === S.member)) S.member = (members.find((m) => m.id === S.data.me) || members[0] || {}).id ?? null;
  const m = state.memberMap.get(S.member);

  view.innerHTML = `
    <div class="page-head">
      <div><h1>💪 Suivi</h1><div class="muted small">Pas, sport, temps dehors et alcool</div></div>
      <div class="actions"><button class="btn" data-settings>⚙️ Réglages</button></div>
    </div>
    <div class="chips chips-scroll act-members" style="margin-bottom:12px">${state.members.map((x) => {
      const on = anyOn(prof(x.id));
      return `<button class="chip ${x.id === S.member ? 'on' : ''} ${on ? '' : 'off'}" data-m="${x.id}" style="--c:${x.color}"><span class="av">${esc(x.avatar)}</span>${esc(x.name)}</button>`;
    }).join('')}</div>
    <div class="act-daynav">
      <button class="icon-btn" data-d="-1" aria-label="Jour précédent">‹</button>
      <button class="btn ghost" data-today><b>${esc(dayLabel(S.day))}</b>${S.day !== t ? ' <span class="small muted">↩︎ aujourd\'hui</span>' : ''}</button>
      <button class="icon-btn" data-d="1" ${S.day >= t ? 'disabled' : ''} aria-label="Jour suivant">›</button>
      <span class="spacer"></span>
      <div class="chips"><button class="chip day ${S.range === 7 ? 'on' : ''}" data-r="7">7 j</button><button class="chip day ${S.range === 30 ? 'on' : ''}" data-r="30">30 j</button></div>
    </div>
    <div class="grid act-grid" id="act-cards"></div>`;

  const cards = view.querySelector('#act-cards');
  if (!m) {
    cards.innerHTML = '<div class="empty card"><span class="big">💪</span>Aucun suivi activé.<br>Choisissez une personne ci-dessus puis ⚙️ Réglages.</div>';
  } else {
    const p = prof(m.id);
    if (p.steps_on) cards.appendChild(stepsCard(m, p));
    if (p.sport_on) cards.appendChild(sportCard(m, p));
    if (p.outdoor_on) cards.appendChild(outdoorCard(m, p, { S, ring, bars, rangeDays, weekDays, bindBars, draw, dayLabel }));
    if (alcoholVisible(p, m)) cards.appendChild(alcoholCard(m, p));
    if (!cards.children.length) cards.innerHTML = `<div class="empty card"><span class="big">${esc(m.avatar)}</span>Aucun suivi activé pour ${esc(m.name)}.</div>`;
  }

  view.querySelectorAll('[data-m]').forEach((b) => {
    b.onclick = () => {
      const id = Number(b.dataset.m);
      if (!anyOn(prof(id))) { settings(state.memberMap.get(id)); return; }
      S.member = id; draw();
    };
  });
  view.querySelectorAll('[data-d]').forEach((b) => { b.onclick = () => { S.day = addDays(S.day, Number(b.dataset.d)); draw(); }; });
  view.querySelector('[data-today]').onclick = () => { S.day = t; draw(); };
  view.querySelectorAll('[data-r]').forEach((b) => {
    b.onclick = async () => { S.range = Number(b.dataset.r); localStorage.setItem('act_range', S.range); if (S.range > 7) await load(); draw(); };
  });
  view.querySelector('[data-settings]').onclick = () => { const x = m || state.memberMap.get(S.data.me) || state.members[0]; if (x) settings(x); };
}

export default async function activity(view) {
  VIEW = view;
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  if (q.get('m')) S.member = Number(q.get('m'));
  if (q.get('day')) S.day = q.get('day');
  const poll = /^\d{4}-\d{2}-\d{2}$/.test(q.get('sondage') || '') ? q.get('sondage') : null;
  if (poll) { S.day = poll; history.replaceState(null, '', '#/activite'); } // ouvert depuis la notification
  await load();
  draw();
  if (poll) openPoll(S.data, S.day).then((d) => { if (d) { S.data = d; draw(); } });
  // temps réel : la saisie de l'autre téléphone ou l'import automatique rafraîchit la page
  let es = null;
  try {
    es = new EventSource('/api/health/events');
    es.addEventListener('change', async (e) => {
      const d = JSON.parse(e.data || '{}');
      if (d.kind === 'activity' && d.by !== state.me.email) { await load(); draw(); }
    });
  } catch { /* pas de SSE */ }
  const onVis = async () => { if (document.visibilityState === 'visible') { await load(); draw(); } };
  document.addEventListener('visibilitychange', onVis);
  return () => { VIEW = null; es && es.close(); document.removeEventListener('visibilitychange', onVis); };
}

// ------------------------------------------------------------------ encart « Mon suivi du jour » (page Aujourd'hui)
export async function todayWidget(container) {
  let data;
  try { data = await api('GET', '/activity/state?days=7'); } catch { return; }
  container.innerHTML = '';
  const banner = pollBanner(data, () => todayWidget(container));
  const me = state.memberMap.get(data.me);
  const p = me && data.profiles.find((x) => x.member_id === me.id);
  if (!p || !(p.steps_on || p.sport_on || p.alcohol_on || p.outdoor_on)) { if (banner) container.appendChild(banner); return; }
  const t = data.today;
  const steps = data.steps.find((r) => r.member_id === me.id && r.day === t);
  const sport = data.sport.find((r) => r.member_id === me.id && r.day === t);
  const alc = data.alcohol.find((r) => r.member_id === me.id && r.day === t);
  const out = dayTotal(data, me.id, t);
  container.innerHTML = `<div class="act-strip card">
    <a href="#/activite" class="act-strip-title"><b>💪 <span class="wide">Mon suivi</span></b></a>
    ${p.steps_on ? `<a href="#/activite" class="act-pill ${steps && steps.steps >= p.steps_goal ? 'ok' : ''}">👣 ${fmtInt(steps ? steps.steps : 0)}<span class="muted wide"> / ${fmtInt(p.steps_goal)}</span></a>` : ''}
    ${p.sport_on ? `<button class="act-pill ${sport ? 'ok' : ''}" data-sport>${sport ? '✅ Séance faite' : '🏁 <span class="wide">Valider ma séance</span><span class="narrow">Ma séance</span>'}</button>` : ''}
    ${p.outdoor_on ? `<button class="act-pill ${out >= p.outdoor_goal ? 'ok' : ''}" data-out aria-label="Ajouter du temps dehors">🌳 ${out == null ? '–' : fmtMin(out)} ＋</button>` : ''}
    ${p.alcohol_on && me.role === 'parent' ? `<span class="act-pill alc"><button data-alc="-1" ${!alc || !alc.units ? 'disabled' : ''}>−</button>🍷 ${alc ? fmtU(alc.units) : '–'}<button data-alc="1">＋</button></span>` : ''}
  </div>`;
  if (banner) container.prepend(banner);
  container.querySelector('[data-out]')?.addEventListener('click', async () => { if (await openAdd(data, t, [me.id])) todayWidget(container); });
  container.querySelector('[data-sport]')?.addEventListener('click', async () => {
    if (sport) { location.hash = '#/activite'; return; }
    await api('PUT', '/activity/sport', { member_id: me.id, day: t, done: true });
    toast('💪 Séance validée !'); celebrate(); todayWidget(container);
  });
  container.querySelectorAll('[data-alc]').forEach((b) => {
    b.onclick = async () => {
      const list = alc ? (alc.drinks.length ? [...alc.drinks] : (alc.units ? [{ label: 'Unités', units: alc.units }] : [])) : [];
      if (Number(b.dataset.alc) > 0) list.push({ label: 'Unité', units: 1 });
      else { const last = list[list.length - 1]; if (!last) return; if (last.units <= 1) list.pop(); else last.units -= 1; }
      const units = list.reduce((s, x) => s + x.units, 0);
      await api('PUT', '/activity/alcohol', { member_id: me.id, day: t, units, drinks: list });
      todayWidget(container);
    };
  });
}
