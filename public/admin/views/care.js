// Santé → 💊 Traitements au long cours et 🌸 Cycle (onglets de la vue Santé)
import { state, el, esc, modal, confirmBox, toast, todayKey, addDays, fromKey, fmtDay } from '../core.js';

// ------------------------------------------------------------------ état
export const C = { data: readLS('soins_cache', null), month: null, showStopped: false, ck: readLS('bilan_vue', { metric: 'energy', range: 90 }) };
function readLS(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
const saveCk = () => { try { localStorage.setItem('bilan_vue', JSON.stringify(C.ck)); } catch { /* quota */ } };
const save = () => { try { localStorage.setItem('soins_cache', JSON.stringify(C.data)); } catch { /* quota */ } };
let redraw = () => {};
export function setRedraw(fn) { redraw = fn; }

async function call(method, url, body) {
  const r = await fetch(`/api/care${url}`, {
    method, credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw new Error('Hors ligne'); });
  if (r.status === 401) { location.href = '/login'; throw new Error('Session expirée'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Erreur ${r.status}`);
  return j;
}
export async function loadCare() { C.data = await call('GET', '/state'); save(); return C.data; }
const reload = async () => { await loadCare(); redraw(); };

// ------------------------------------------------------------------ utilitaires
const COLORS = ['#a855f7', '#0ea5e9', '#14b8a6', '#84cc16', '#eab308', '#f97316', '#e11d48', '#64748b'];
const DAYS = [[1, 'L'], [2, 'M'], [3, 'M'], [4, 'J'], [5, 'V'], [6, 'S'], [0, 'D']];
const INSTR = ['À jeun, 30 min avant le petit-déjeuner', 'Pendant le repas', 'Au coucher', 'Loin des repas', 'Avec un grand verre d\'eau'];
const members = () => state.members;
const mem = (id) => state.memberMap.get(Number(id));
const trt = (id) => C.data.treatments.find((t) => t.id === Number(id));
const fmtNum = (v) => (v == null ? '' : String(v).replace('.', ','));
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const firstName = (email) => { const n = (email || '').split('@')[0].split('.')[0]; return n ? n[0].toUpperCase() + n.slice(1) : ''; };
const short = (k) => fmtDay(k, { weekday: 'short', day: 'numeric', month: 'short' });
function schedText(t) {
  const days = !t.days ? 'Tous les jours' : t.days.length === 5 && !t.days.includes(0) && !t.days.includes(6) ? 'En semaine'
    : DAYS.filter(([d]) => t.days.includes(d)).map(([d]) => ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'][d]).join(' ');
  return `${days} à ${t.times.join(', ')}`;
}

const dayMonth = (k) => fmtDay(k, { day: 'numeric', month: 'short' });
const between = (a, b) => (a === b ? `le ${dayMonth(a)}` : a.slice(0, 7) === b.slice(0, 7) ? `entre le ${Number(a.slice(8))} et le ${dayMonth(b)}` : `entre le ${dayMonth(a)} et le ${dayMonth(b)}`);
/** « d'ici 3 à 9 j » (fourchette à 8 chances sur 10), à partir de { today?, low, high } ou d'un cycle complet. */
function inDays(c) {
  const low = c.forecast?.low || c.low; const high = c.forecast?.high || c.high;
  if (!low) return `dans ${c.next_in} j`;
  const today = c.today || todayKey();
  const a = Math.max(0, dBetween(today, low)); const b = dBetween(today, high);
  return a === 0 ? `d'ici ${b} j` : `dans ${a} à ${b} j`;
}

// ================================================================== résumés pour les autres vues
/** Puces sur la carte d'un membre (accueil Santé) */
export function memberPills(mid) {
  if (!C.data) return '';
  const today = C.data.today;
  const doses = (C.data.doses[today] || []).filter((d) => d.member_id === mid);
  let h = doses.map((d) => {
    const ok = d.status === 'taken';
    return `<span class="med-pill ${ok ? 'ready' : ''}" style="--pc:${d.color}"><i></i>${esc(d.name)} · ${ok ? `✓ ${fmtTime(d.at)}` : d.status === 'skipped' ? 'passée' : d.time}</span>`;
  }).join('');
  const c = C.data.cycles.find((x) => x && x.member_id === mid && !x.hidden && x.periods?.length);
  if (c) h += `<span class="med-pill cyc"><i></i>${c.in_period ? `🌸 Règles · J${c.period_day}` : c.late ? `🌸 Retard ${c.late} j` : `🌸 J${c.day_of_cycle} · règles ${inDays(c)}`}</span>`;
  return h;
}

// ================================================================== TRAITEMENTS
export function viewTreatments() {
  if (!C.data) return '<div class="empty">Chargement…</div>';
  const today = C.data.today; const tomorrow = addDays(today, 1);
  const doses = C.data.doses[today] || [];
  const active = C.data.treatments.filter((t) => t.active && (!t.end_date || t.end_date >= today));
  const stopped = C.data.treatments.filter((t) => !active.includes(t));
  let h = `<div class="grid grid-2"><div class="stack" style="gap:14px">
    <section class="card"><div class="row" style="margin-bottom:6px"><h2>💊 Aujourd'hui</h2><span class="spacer"></span>
      <span class="small muted">${doses.filter((d) => d.status === 'taken').length}/${doses.length} pris</span></div>
      ${doses.length ? doses.map(doseRow).join('') : '<div class="empty small">Aucune prise prévue aujourd\'hui</div>'}</section>`;
  const tmr = C.data.doses[tomorrow] || [];
  if (tmr.length) {
    h += `<section class="card"><h3 style="margin-bottom:6px">🌅 Demain</h3>${tmr.map((d) => `<div class="dose-row soft">
      <span class="d-time">${d.time}</span><span class="d-emo">${esc(d.emoji)}</span>
      <div style="flex:1;min-width:0"><b>${esc(d.name)}</b> <span class="small muted">${esc(mem(d.member_id)?.avatar || '')} ${esc(mem(d.member_id)?.name || '')}</span></div></div>`).join('')}</section>`;
  }
  h += `</div><div class="stack" style="gap:14px">
    <section class="card"><div class="row" style="margin-bottom:6px"><h2>📋 Traitements en cours</h2><span class="spacer"></span>
      <button class="btn small primary" data-act="trt-new">＋ Ajouter</button></div>
      ${active.length ? active.map(trtCard).join('') : `<div class="empty small">Aucun traitement.<br>Ex. Levothyrox tous les matins à jeun, un antibiotique 7 jours, de la vitamine D le dimanche…</div>`}</section>`;
  if (stopped.length) {
    h += `<section class="card"><button class="link-btn" data-act="trt-stopped">${C.showStopped ? '▾' : '▸'} Traitements terminés (${stopped.length})</button>
      ${C.showStopped ? stopped.map(trtCard).join('') : ''}</section>`;
  }
  h += `<p class="small muted">Rappel à l'heure de la prise sur le téléphone de la personne (ou des parents pour un enfant), avec un bouton « ✅ Pris »
    directement dans la notification. Le stock et la date de l'ordonnance créent une tâche dans le Kanban quand il est temps d'y penser.</p></div></div>`;
  return h;
}
function doseRow(d) {
  const m = mem(d.member_id);
  const late = !d.status && d.time < new Date().toTimeString().slice(0, 5);
  const st = d.status === 'taken' ? `<button class="d-st ok" data-act="dose-undo" data-t="${d.treatment_id}" data-time="${d.time}" data-date="${d.date}">✅ ${fmtTime(d.at)}${d.by ? `<small>${esc(firstName(d.by))}</small>` : ''}</button>`
    : d.status === 'skipped' ? `<button class="d-st" data-act="dose-undo" data-t="${d.treatment_id}" data-time="${d.time}" data-date="${d.date}">⏭️ Passée</button>`
      : `<button class="btn small primary" data-act="dose-take" data-t="${d.treatment_id}" data-time="${d.time}" data-date="${d.date}">✅ Pris</button>
         <button class="icon-btn" data-act="dose-more" data-t="${d.treatment_id}" data-time="${d.time}" data-date="${d.date}" aria-label="Plus">⋯</button>`;
  return `<div class="dose-row ${d.status === 'taken' ? 'done' : ''} ${late ? 'late' : ''}" style="--pc:${d.color}">
    <span class="d-time">${d.time}</span><span class="d-emo">${esc(d.emoji)}</span>
    <div style="flex:1;min-width:0"><b>${esc(d.name)}</b>${d.dose ? ` <span class="muted">${esc(d.dose)}</span>` : ''}
      <div class="small muted ellipsis">${m ? `${esc(m.avatar)} ${esc(m.name)}` : ''}${d.instructions ? ` · ${esc(d.instructions)}` : ''}${d.status === 'snoozed' ? ` · ⏰ reporté à ${fmtTime(d.at)}` : late ? ' · <b class="warn">en retard</b>' : ''}</div></div>
    ${st}</div>`;
}
function trtCard(t) {
  const m = mem(t.member_id);
  const a = t.adherence || { days: [], rate: null };
  const dots = a.days.map((x) => `<i class="ad ${x.s}" title="${esc(short(x.date))}"></i>`).join('');
  const stock = t.stock != null ? `<span class="${t.days_left != null && t.days_left <= t.stock_alert ? 'warn' : ''}">📦 ${fmtNum(t.stock)} prise${t.stock > 1 ? 's' : ''} · ~${t.days_left} j</span>` : '';
  const rx = t.rx_until ? `<span class="${t.rx_until <= addDays(C.data.today, 21) ? 'warn' : ''}">🩺 ordonnance → ${esc(short(t.rx_until))}</span>` : '';
  const end = t.end_date ? `<span>🏁 ${t.end_date < C.data.today ? 'terminé le' : 'jusqu\'au'} ${esc(short(t.end_date))}</span>` : '<span>♾️ au long cours</span>';
  return `<div class="trt-card clickable" data-act="trt-edit" data-id="${t.id}" style="--pc:${t.color}">
    <div class="row" style="gap:10px"><span class="h-ic" style="background:color-mix(in srgb, ${t.color} 20%, transparent)">${esc(t.emoji)}</span>
      <div style="flex:1;min-width:0"><b>${esc(t.name)}</b>${t.dose ? ` <span class="muted">${esc(t.dose)}</span>` : ''}
        <div class="small muted">${m ? `${esc(m.avatar)} ${esc(m.name)} · ` : ''}${esc(schedText(t))}${t.remind ? '' : ' · 🔕'}</div></div>
      <span class="muted">›</span></div>
    <div class="trt-meta small muted">${end}${stock}${rx}</div>
    ${t.active && a.days.length ? `<div class="adh"><span class="dots">${dots}</span><span class="small muted">${a.rate != null ? `${a.rate} % sur 30 j` : ''}</span></div>` : ''}
  </div>`;
}

// --- actions sur les prises
async function setDose(b, status, extra = {}) {
  await call('POST', '/doses', { treatment_id: Number(b.dataset.t), date: b.dataset.date, time: b.dataset.time, status, ...extra });
  await reload();
}
async function doseMore(b) {
  const t = trt(b.dataset.t);
  const body = el(`<div class="stack"><p class="muted" style="margin:0">${esc(t.emoji)} ${esc(t.name)} · prise de ${esc(b.dataset.time)}</p>
    <button type="button" class="btn" data-v="snooze15">⏰ Me le rappeler dans 15 min</button>
    <button type="button" class="btn" data-v="snooze60">⏰ Dans 1 heure</button>
    <button type="button" class="btn" data-v="skip">⏭️ Passer cette prise (oubli, consigne du médecin…)</button></div>`);
  let v = null;
  body.addEventListener('click', (e) => { const x = e.target.closest('[data-v]'); if (x) { v = x.dataset.v; body.closest('.modal-back').querySelector('[data-close]').click(); } });
  await modal({ title: 'Cette prise', body, actions: [] });
  if (v === 'skip') await setDose(b, 'skipped');
  else if (v) { await setDose(b, 'snoozed', { minutes: v === 'snooze15' ? 15 : 60 }); toast(`⏰ Rappel dans ${v === 'snooze15' ? '15 min' : '1 heure'}`); }
}

// --- fiche traitement
async function sheetTreatment(t = null) {
  const today = C.data.today;
  const defMember = state.me?.member_id || members()[0]?.id;
  const cur = t ? structuredClone(t) : { member_id: defMember, name: '', emoji: '💊', dose: '', instructions: '', times: ['08:00'], days: null,
    start_date: today, end_date: null, remind: true, remind_again: 60, stock: null, stock_alert: 7, rx_until: null,
    color: COLORS[C.data.treatments.length % COLORS.length], notes: '' };
  let times = [...cur.times]; let days = cur.days ? [...cur.days] : null; let color = cur.color; let mid = cur.member_id;
  let duration = cur.end_date ? 'date' : 'long';
  const body = el('<div class="stack trt-form" style="gap:12px"></div>');
  const keep = () => {
    const q = (s) => body.querySelector(s);
    cur.name = q('.tn').value; cur.emoji = q('.te').value; cur.dose = q('.td').value; cur.instructions = q('.ti').value;
    cur.start_date = q('.tsd').value || today; cur.remind = q('.tr').checked; cur.remind_again = Number(q('.tra').value);
    cur.stock = q('.ts').value; cur.stock_alert = Number(q('.tsa').value); cur.rx_until = q('.trx').value || null; cur.notes = q('.tno').value;
    times = [...body.querySelectorAll('.tt')].map((x) => x.value).filter(Boolean);
    if (duration === 'date') cur.end_date = q('.ted')?.value || null;
    else if (duration === 'days') { const n = Number(q('.tnd')?.value) || 0; cur.end_date = n > 0 ? addDays(cur.start_date, n - 1) : null; cur._n = n; }
    else cur.end_date = null;
  };
  const paint = () => {
    body.innerHTML = `
      <div class="chips">${members().map((m) => `<button type="button" class="chip ${m.id === mid ? 'on' : ''}" style="--c:${m.color}" data-x="m" data-v="${m.id}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`).join('')}</div>
      <div class="row"><label class="field" style="width:70px">Emoji<input type="text" class="te" maxlength="8" value="${esc(cur.emoji)}" style="text-align:center;font-size:1.3rem"></label>
        <label class="field" style="flex:1">Médicament<input type="text" class="tn" maxlength="80" value="${esc(cur.name)}" placeholder="Levothyrox, Doliprane, Vitamine D…"></label></div>
      <label class="field">Dose<input type="text" class="td" maxlength="80" value="${esc(cur.dose || '')}" placeholder="1 comprimé 75 µg, 5 ml, 1 pipette…"></label>
      <label class="field">Consigne<input type="text" class="ti" maxlength="200" value="${esc(cur.instructions || '')}" placeholder="À jeun, pendant le repas…"></label>
      <div class="chips">${INSTR.map((x) => `<button type="button" class="chip small" data-x="instr" data-v="${esc(x)}">${esc(x)}</button>`).join('')}</div>
      <label class="field">Heures de prise</label>
      <div class="times">${times.map((x, i) => `<span class="time-in"><input type="time" class="tt" value="${esc(x)}">${times.length > 1 ? `<button type="button" class="x" data-x="tdel" data-i="${i}">✕</button>` : ''}</span>`).join('')}
        <button type="button" class="chip" data-x="tadd">＋ heure</button></div>
      <div class="chips"><button type="button" class="chip ${!days ? 'on' : ''}" data-x="alldays">Tous les jours</button>
        ${DAYS.map(([d, l]) => `<button type="button" class="chip ${days && days.includes(d) ? 'on' : ''}" data-x="day" data-v="${d}">${l}</button>`).join('')}</div>
      <div class="row"><label class="field" style="flex:1">Début<input type="date" class="tsd" value="${esc(cur.start_date)}"></label></div>
      <div class="seg">${[['long', 'Au long cours'], ['days', 'Pendant N jours'], ['date', 'Jusqu\'au…']].map(([k, l]) => `<button type="button" class="${duration === k ? 'on' : ''}" data-x="dur" data-v="${k}">${l}</button>`).join('')}</div>
      ${duration === 'days' ? `<label class="field">Nombre de jours<input type="number" class="tnd" min="1" max="365" value="${cur._n || (cur.end_date ? Math.round((fromKey(cur.end_date) - fromKey(cur.start_date)) / 864e5) + 1 : 7)}"></label>` : ''}
      ${duration === 'date' ? `<label class="field">Dernier jour<input type="date" class="ted" value="${esc(cur.end_date || '')}"></label>` : ''}
      <label class="check"><input type="checkbox" class="tr" ${cur.remind ? 'checked' : ''}> 🔔 Rappel à l'heure de la prise</label>
      <label class="field">Relancer si rien n'est coché<select class="tra">${[[0, 'Non'], [15, 'Après 15 min'], [30, 'Après 30 min'], [60, 'Après 1 heure'], [120, 'Après 2 heures']].map(([v, l]) => `<option value="${v}" ${Number(cur.remind_again) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <div class="row"><label class="field" style="flex:1">Stock (prises restantes)<input type="number" class="ts" min="0" step="1" value="${cur.stock ?? ''}" placeholder="vide = pas de suivi"></label>
        <label class="field" style="flex:1">Prévenir quand il reste<select class="tsa">${[3, 5, 7, 10, 14].map((n) => `<option value="${n}" ${Number(cur.stock_alert) === n ? 'selected' : ''}>${n} jours</option>`).join('')}</select></label></div>
      <label class="field">Ordonnance valable jusqu'au<input type="date" class="trx" value="${esc(cur.rx_until || '')}"></label>
      <div class="small muted" style="margin-top:-6px">3 semaines avant : tâche « RDV médecin » dans le Kanban. Stock bas : tâche « Pharmacie ».</div>
      <label class="field">Couleur</label><div class="swatches">${COLORS.map((c) => `<button type="button" class="sw ${c === color ? 'on' : ''}" style="background:${c}" data-x="color" data-v="${c}"></button>`).join('')}</div>
      <label class="field">Notes<textarea class="tno" maxlength="1000" placeholder="Prescrit par…, prise de sang tous les 3 mois…">${esc(cur.notes || '')}</textarea></label>`;
  };
  paint();
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]'); if (!b) return;
    keep();
    const x = b.dataset.x; const v = b.dataset.v;
    if (x === 'm') mid = Number(v);
    else if (x === 'instr') cur.instructions = v;
    else if (x === 'tadd') times.push(times.length ? (times.at(-1) < '18:00' ? '20:00' : '08:00') : '08:00');
    else if (x === 'tdel') times.splice(Number(b.dataset.i), 1);
    else if (x === 'alldays') days = null;
    else if (x === 'day') { const d = Number(v); const cur2 = days || [0, 1, 2, 3, 4, 5, 6]; days = cur2.includes(d) ? cur2.filter((y) => y !== d) : [...cur2, d]; if (days.length === 7) days = null; }
    else if (x === 'dur') duration = v;
    else if (x === 'color') color = v;
    paint();
  });
  const payload = () => {
    keep();
    return { member_id: mid, name: cur.name, emoji: cur.emoji, dose: cur.dose, instructions: cur.instructions, times, days, start_date: cur.start_date,
      end_date: cur.end_date, remind: cur.remind, remind_again: cur.remind_again, stock: cur.stock === '' ? null : cur.stock, stock_alert: cur.stock_alert,
      rx_until: cur.rx_until, color, notes: cur.notes };
  };
  const actions = [];
  if (t) {
    actions.push({ label: '🗑️', cls: 'danger left', onClick: async () => {
      if (!(await confirmBox(`Supprimer ${t.name} et tout son historique de prises ? (Pour un traitement fini, préfère « Arrêter ».)`))) return false;
      await call('DELETE', `/treatments/${t.id}`);
    } });
    if (t.active && (!t.end_date || t.end_date >= today)) {
      actions.push({ label: '⏹️ Arrêter', onClick: async () => {
        if (!(await confirmBox(`Arrêter ${t.name} à partir d'aujourd'hui ? L'historique est conservé.`, 'Arrêter'))) return false;
        await call('POST', `/treatments/${t.id}/stop`);
      } });
    } else actions.push({ label: '▶️ Reprendre', onClick: async () => { await call('POST', `/treatments/${t.id}/resume`); } });
  }
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const p = payload();
    if (t) await call('PUT', `/treatments/${t.id}`, p); else await call('POST', '/treatments', p);
  } });
  const r = await modal({ title: t ? `${t.emoji} ${t.name}` : '＋ Nouveau traitement', body, actions });
  if (r) await reload();
}

// ================================================================== CYCLE
export function viewCycle() {
  if (!C.data) return '<div class="empty">Chargement…</div>';
  const list = C.data.cycles.filter(Boolean);
  let h = '';
  for (const c of list) h += c.hidden ? hiddenCard(c) : cycleBlock(c);
  const free = members().filter((m) => !list.some((c) => c.member_id === m.id));
  const chips = `<div class="chips">${free.map((m) => `<button class="chip" style="--c:${m.color}" data-act="cy-enable" data-m="${m.id}"><span class="av">${esc(m.avatar)}</span>Activer pour ${esc(m.name)}</button>`).join('')}</div>`;
  h += list.length
    ? (free.length ? `<details class="card" style="margin-top:14px"><summary class="small muted">🌸 Suivre une autre personne</summary><div style="margin-top:10px">${chips}</div></details>` : '')
    : `<section class="card stack"><h2>🌸 Suivi du cycle</h2>
      <div class="small muted">Noter les règles en deux touches, voir arriver les prochaines, suivre les symptômes.
      Pendant les règles, les menus mettent en avant les plats riches en fer 💪. Rien n'apparaît sur l'écran de la maison.</div>${chips}</section>`;
  h += `<p class="small muted" style="text-align:center">Prévisions indicatives, calculées sur les cycles notés. Ce n'est pas un moyen de contraception ni un avis médical.</p>`;
  return h;
}
function hiddenCard(c) {
  const m = mem(c.member_id);
  return `<section class="card"><div class="row"><span style="font-size:1.6rem">🔒</span><div><b>Suivi privé de ${esc(m?.name || '?')}</b>
    <div class="small muted">Visible uniquement par ${esc(m?.name || 'la personne')}.${c.profile.iron_boost ? ' Les menus mettent quand même en avant les plats riches en fer au bon moment.' : ''}</div></div></div></section>`;
}
function statusHTML(c) {
  if (!c.periods.length) return { big: 'Pas encore de règles notées', sub: 'Note le premier jour de tes dernières règles pour lancer les prévisions.' };
  if (c.in_period) return { big: `Règles · jour ${c.period_day}`, sub: `Durée moyenne ${c.avg_period} jours` };
  if (c.late) return { big: `Retard de ${c.late} jour${c.late > 1 ? 's' : ''}`, sub: `Règles attendues vers le ${short(c.expected_start || c.next_start)}` };
  if (c.forecast) return { big: `Jour ${c.day_of_cycle}`, sub: `Règles probables ${between(c.forecast.low, c.forecast.high)}` };
  return { big: `Jour ${c.day_of_cycle}`, sub: c.next_in === 0 ? 'Règles prévues aujourd\'hui' : `Règles dans ${c.next_in} jour${c.next_in > 1 ? 's' : ''} · ${short(c.next_start)}` };
}
function cycleBlock(c) {
  const m = mem(c.member_id); const p = c.profile;
  const st = statusHTML(c);
  const todayE = c.days.find((d) => d.date === c.today);
  const ring = c.day_of_cycle && !c.late ? Math.min(1, c.day_of_cycle / (dBetween(c.periods.at(-1).start, c.next_start) || c.avg_cycle)) : 1;
  const flows = C.data.flows.filter(([v]) => v >= 2);
  const me = state.me?.member_id === c.member_id;
  // symptômes fréquents pendant les règles
  const inP = (k) => c.periods.some((x) => k >= x.start && k <= x.end);
  const counts = {};
  for (const d of c.days) for (const s of d.symptoms) counts[s] = (counts[s] || 0) + (inP(d.date) ? 1 : 0.5);
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k]) => C.data.symptoms.find((s) => s[0] === k)).filter(Boolean);
  let h = `<div class="grid grid-2" style="margin-bottom:14px"><div class="stack" style="gap:14px">
    <section class="card cy-head" style="--mc:${m?.color || '#e11d48'}">
      <div class="row" style="gap:14px">
        <div class="cy-ring ${c.in_period ? 'on' : ''} ${c.late ? 'late' : ''}" style="--p:${ring}"><span>${c.in_period ? '🩸' : c.late ? '⏳' : '🌸'}</span></div>
        <div style="flex:1;min-width:0"><div class="small muted">${esc(m?.avatar || '')} ${esc(m?.name || '')}${p.private ? ' · 🔒 privé' : ''}</div>
          <div class="cy-big">${esc(st.big)}</div><div class="small muted">${esc(st.sub)}</div></div></div>
      <div class="cy-actions">
        ${c.in_period ? `<div class="small muted" style="width:100%">Aujourd'hui :</div>
          ${flows.map(([v, e, l]) => `<button class="chip ${todayE?.flow === v ? 'on' : ''}" data-act="cy-flow" data-m="${c.member_id}" data-v="${v}">${e} ${l}</button>`).join('')}
          <button class="chip ${todayE && todayE.flow < 2 ? 'on' : ''}" data-act="cy-flow" data-m="${c.member_id}" data-v="0">✓ Terminées</button>`
    : `<button class="btn primary" data-act="cy-start" data-m="${c.member_id}">🩸 ${me ? 'Mes règles ont' : 'Les règles ont'} commencé aujourd'hui</button>
          <button class="btn" data-act="cy-start-other" data-m="${c.member_id}">📅 Un autre jour</button>`}
        <button class="btn" data-act="cy-day" data-m="${c.member_id}" data-d="${c.today}">🩺 Symptômes</button>
        ${p.checkin || c.checkins.length ? ckTodayBtn(c, me) : ''}
      </div>
    </section>
    ${forecastSection(c)}
    <section class="card">${calendarHTML(c)}</section>
  </div><div class="stack" style="gap:14px">
    <section class="card"><h2 style="margin-bottom:8px">📊 Repères</h2>
      <div class="stats">
        <div class="card stat"><div class="k">Cycle moyen</div><div class="v">${c.avg_cycle} j</div></div>
        <div class="card stat"><div class="k">Règles</div><div class="v">${c.avg_period} j</div></div>
        <div class="card stat"><div class="k">Date centrale</div><div class="v" style="font-size:1rem">${c.next_start ? esc(fmtDay(c.next_start, { day: 'numeric', month: 'short' })) : '–'}</div></div></div>
      <div class="small muted" style="margin-top:6px">${c.from_history ? `Moyenne des ${c.n_cycles} dernier${c.n_cycles > 1 ? 's' : ''} cycle${c.n_cycles > 1 ? 's' : ''}` : 'Valeurs de départ : elles s\'ajustent dès 2 règles notées'}${c.fertile ? ` · ovulation estimée vers le ${esc(short(c.ovulation))}` : ''}</div>
      ${c.cycles.length ? `<div class="cy-hist">${c.cycles.slice(-6).reverse().map((x) => `<div class="ch-row"><span class="small">${esc(fmtDay(x.start, { day: 'numeric', month: 'short' }))}</span>
        <span class="ch-bar"><i style="width:${Math.min(100, (x.len / 45) * 100)}%" class="${x.ok ? '' : 'odd'}"></i></span><b class="small">${x.len} j</b></div>`).join('')}</div>` : ''}
      ${top.length ? `<div class="small muted" style="margin-top:10px">Symptômes fréquents : ${top.map((s) => `${s[1]} ${esc(s[2].toLowerCase())}`).join(' · ')}</div>` : ''}
    </section>
    ${p.checkin || c.checkins.length ? checkinSection(c) : ''}
    ${dischargeSection(c)}
    <section class="card stack"><h2>⚙️ Réglages</h2>
      <label class="field">Visible par<select data-cy="private" data-m="${c.member_id}">
        <option value="0" ${!p.private ? 'selected' : ''}>Les deux parents</option>
        <option value="1" ${p.private ? 'selected' : ''} ${!me && !p.private ? 'disabled' : ''}>${esc(m?.name || 'Elle')} seulement</option></select></label>
      ${!me && !p.private ? `<div class="small muted" style="margin-top:-6px">Seule ${esc(m?.name || 'la personne')} peut rendre le suivi privé, depuis son téléphone.</div>` : ''}
      <label class="check"><input type="checkbox" data-cy="notify" data-m="${c.member_id}" ${p.notify ? 'checked' : ''}> 🔔 Prévenir 2 jours avant, et en cas de retard (sur le téléphone de ${esc(m?.name || 'la personne')} uniquement)</label>
      <label class="check"><input type="checkbox" data-cy="checkin" data-m="${c.member_id}" ${p.checkin ? 'checked' : ''}> 📝 Bilan du soir : énergie, moral, alimentation, sommeil… (notification sur le téléphone de ${esc(m?.name || 'la personne')})</label>
      ${p.checkin ? `<label class="field">Heure du rappel<select data-cy="checkin_time" data-m="${c.member_id}">${['19:00', '19:30', '20:00', '20:30', '20:45', '21:00', '21:15', '21:30', '22:00', '22:30'].concat(p.checkin_time).filter((x, i, a) => a.indexOf(x) === i).sort()
    .map((t) => `<option ${t === p.checkin_time ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <div class="small muted" style="margin-top:-6px">Pas de rappel si le bilan est déjà rempli. Bouton « ⏰ Dans 1 h » dans la notification.</div>` : ''}
      <label class="check"><input type="checkbox" data-cy="iron_boost" data-m="${c.member_id}" ${p.iron_boost ? 'checked' : ''}> 💪 Menus : plats riches en fer pendant les règles</label>
      <label class="check"><input type="checkbox" data-cy="fertility" data-m="${c.member_id}" ${p.fertility ? 'checked' : ''}> Afficher la fenêtre de fertilité estimée</label>
      <div class="row"><label class="field" style="flex:1">Cycle habituel<select data-cy="cycle_len" data-m="${c.member_id}">${Array.from({ length: 16 }, (_, i) => 21 + i).map((n) => `<option ${n === p.cycle_len ? 'selected' : ''} value="${n}">${n} jours</option>`).join('')}</select></label>
        <label class="field" style="flex:1">Règles<select data-cy="period_len" data-m="${c.member_id}">${[2, 3, 4, 5, 6, 7, 8].map((n) => `<option ${n === p.period_len ? 'selected' : ''} value="${n}">${n} jours</option>`).join('')}</select></label></div>
      <div class="small muted" style="margin-top:-6px">Utilisés tant qu'il n'y a pas assez d'historique.</div>
      <button class="btn ghost" data-act="cy-disable" data-m="${c.member_id}">Arrêter le suivi…</button>
    </section>
  </div></div>`;
  return h;
}

/** Probabilité de début des règles, jour par jour (toucher une barre donne le détail). */
function forecastSection(c) {
  const f = c.forecast;
  if (!f) return '';
  const max = Math.max(...f.days.map((d) => d.p));
  const inCore = (k) => k >= f.core_low && k <= f.core_high;
  const pct = (p) => `${Math.max(1, Math.round(p * 100))} %`;
  const bars = f.days.map((d) => `<button type="button" class="fc-bar ${inCore(d.date) ? 'core' : ''}" data-act="cy-prob"
      data-t="${esc(`${short(d.date)} : ${pct(d.p)} de chances que les règles commencent ce jour-là`)}" aria-label="${esc(`${short(d.date)} : ${pct(d.p)}`)}" title="${esc(`${short(d.date)} : ${pct(d.p)}`)}">
      <i style="height:${Math.round((d.p / max) * 90)}px"></i><span>${Number(d.date.slice(8))}</span></button>`).join('');
  const n = c.cycles.filter((x) => x.ok).length;
  return `<section class="card"><h2 style="margin-bottom:6px">🔮 Prochaines règles</h2>
    <div><b>8 chances sur 10</b> : ${esc(between(f.low, f.high))}</div>
    <div><b>1 chance sur 2</b> : ${esc(between(f.core_low, f.core_high))}</div>
    <div class="fc-bars">${bars}</div>
    <div class="small muted fc-cap" aria-live="polite">Touche une barre pour voir la probabilité du jour. ${c.in_period ? '' : `Dans les 7 jours : ${Math.round(f.week * 100)} %.`}</div>
    <div class="small muted" style="margin-top:6px">${n < 3 ? `Calculé sur ${n} cycle${n > 1 ? 's' : ''} seulement : ajoute d'anciennes règles pour affiner la fourchette.` : `Calculé sur ${Math.min(n, 12)} cycles, les plus récents comptent davantage. La fourchette se resserre quand les cycles sont réguliers.`}</div>
    <button class="btn small" style="margin-top:8px" data-act="cy-past" data-m="${c.member_id}">📅 Ajouter d'anciennes règles</button>
  </section>`;
}

function calendarHTML(c) {
  const key = `${c.member_id}`;
  C.month = C.month || {};
  const base = C.month[key] || c.today.slice(0, 7);
  const [y, mo] = base.split('-').map(Number);
  const first = `${base}-01`;
  const start = addDays(first, -((fromKey(first).getDay() + 6) % 7));
  const flowOf = new Map(c.days.map((d) => [d.date, d]));
  const ckOf = new Set((c.checkins || []).map((x) => x.date));
  const dsOf = new Set((c.checkins || []).filter((x) => x.disch).map((x) => x.date));
  const pred = (k) => c.predicted.some((r) => !r.current && k >= r.start && k <= r.end);
  const prob = new Map((c.forecast?.days || []).map((d) => [d.date, d.p]));
  const pMax = Math.max(...prob.values(), 0.001);
  const fert = (k) => c.fertile && k >= c.fertile.start && k <= c.fertile.end;
  let h = `<div class="row cal-nav"><button class="icon-btn" data-act="cy-month" data-m="${c.member_id}" data-n="-1" aria-label="Mois précédent">◀</button>
    <b class="cap" style="flex:1;text-align:center">${esc(new Date(y, mo - 1, 15).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }))}</b>
    <button class="icon-btn" data-act="cy-month" data-m="${c.member_id}" data-n="1" aria-label="Mois suivant">▶</button></div>
    <div class="cal">${['L', 'M', 'M', 'J', 'V', 'S', 'D'].map((d) => `<span class="cal-h">${d}</span>`).join('')}`;
  for (let i = 0; i < 42; i++) {
    const k = addDays(start, i);
    if (i >= 35 && k.slice(0, 7) !== base) break;
    const d = flowOf.get(k);
    const cls = [k.slice(0, 7) !== base ? 'out' : '', k === c.today ? 'today' : '', d && d.flow ? `f${d.flow}` : '', !d?.flow && pred(k) ? 'pred' : '',
      fert(k) ? 'fert' : '', k === c.ovulation ? 'ovu' : '', k > c.today ? 'future' : ''].filter(Boolean).join(' ');
    h += `<button class="cal-d ${cls}" data-act="cy-day" data-m="${c.member_id}" data-d="${k}">${Number(k.slice(8))}${d && (d.symptoms.length || d.note) ? '<i class="sy"></i>' : ''}${ckOf.has(k) ? '<i class="ck"></i>' : ''}${dsOf.has(k) ? '<i class="ds"></i>' : ''}${prob.has(k) && !d?.flow ? `<i class="pw" style="opacity:${(0.25 + 0.75 * (prob.get(k) / pMax)).toFixed(2)}"></i>` : ''}</button>`;
  }
  h += `</div><div class="cal-legend small muted"><span><i class="lg f3"></i>règles</span><span><i class="lg pred"></i>prévues</span>${prob.size ? '<span><i class="lg pw"></i>début possible</span>' : ''}
    ${c.fertile ? '<span><i class="lg fert"></i>fertilité (estim.)</span>' : ''}<span><i class="lg sy"></i>symptômes</span>${ckOf.size ? '<span><i class="lg ck"></i>bilan</span>' : ''}${dsOf.size ? '<span><i class="lg ds"></i>pertes</span>' : ''}</div>`;
  return h;
}

async function sheetDay(mid, date) {
  const c = C.data.cycles.find((x) => x && x.member_id === mid);
  if (date > c.today) return toast('Ce jour n\'est pas encore passé 🙂');
  const cur = c.days.find((d) => d.date === date) || { flow: 0, symptoms: [], note: '' };
  let flow = cur.flow; let sym = [...cur.symptoms];
  const body = el('<div class="stack" style="gap:12px"></div>');
  const paint = () => {
    const note = body.querySelector('.cn')?.value ?? cur.note ?? '';
    body.innerHTML = `<label class="field">Règles</label>
      <div class="chips">${C.data.flows.map(([v, e, l]) => `<button type="button" class="chip ${flow === v ? 'on' : ''}" data-f="${v}">${e} ${l}</button>`).join('')}</div>
      <label class="field">Symptômes</label>
      <div class="chips">${C.data.symptoms.map(([k, e, l]) => `<button type="button" class="chip ${sym.includes(k) ? 'on' : ''}" data-s="${k}">${e} ${l}</button>`).join('')}</div>
      <label class="field">Note<input type="text" class="cn" maxlength="500" value="${esc(note || '')}" placeholder="Ex. pris un Spasfon, migraine le soir…"></label>`;
  };
  paint();
  body.addEventListener('click', (e) => {
    const f = e.target.closest('[data-f]'); const s = e.target.closest('[data-s]');
    if (f) flow = Number(f.dataset.f);
    else if (s) sym = sym.includes(s.dataset.s) ? sym.filter((x) => x !== s.dataset.s) : [...sym, s.dataset.s];
    else return;
    paint();
  });
  const exists = c.days.some((d) => d.date === date);
  const actions = [];
  if (exists) actions.push({ label: '🗑️ Effacer', cls: 'danger left', onClick: async () => { await call('DELETE', `/cycle/${mid}/days/${date}`); } });
  actions.push({ label: c.checkins.some((x) => x.date === date) ? '📝 Voir le bilan' : '📝 Bilan', value: 'bilan' });
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    await call('PUT', `/cycle/${mid}/days/${date}`, { flow, symptoms: sym, note: body.querySelector('.cn').value });
  } });
  const r = await modal({ title: `🌸 ${fmtDay(date, { weekday: 'long', day: 'numeric', month: 'long' })}`, body, actions });
  if (r === 'bilan') return sheetCheckin(mid, date);
  if (r) await reload();
}

/** Reprendre l'historique d'une autre appli : plusieurs débuts de règles d'un coup. */
async function pickPastStarts(mid) {
  const input = '<input type="date" class="sd" aria-label="Premier jour des règles">';
  const body = el(`<div class="stack"><div class="small muted">Recopie le premier jour de chaque règles depuis ton ancienne appli.
    6 à 12 dates donnent déjà une bonne fourchette. L'ordre n'a pas d'importance, mais n'en saute pas.</div>
    <div class="stack dates" style="gap:8px">${input.repeat(4)}</div><button type="button" class="btn small more">＋ Une autre date</button></div>`);
  body.querySelectorAll('.sd').forEach((x) => { x.max = C.data.today; });
  body.querySelector('.more').addEventListener('click', () => {
    const n = el(input); n.max = C.data.today; body.querySelector('.dates').append(n); n.focus();
  });
  const n = await modal({ title: '📅 Anciennes règles', body, actions: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const dates = [...new Set([...body.querySelectorAll('.sd')].map((x) => x.value).filter(Boolean))];
    if (!dates.length) { toast('Ajoute au moins une date', true); return false; }
    await call('POST', `/cycle/${mid}/starts`, { dates });
    return dates.length;
  } }] });
  if (n) { await reload(); toast(`📅 ${n} date${n > 1 ? 's' : ''} ajoutée${n > 1 ? 's' : ''}`); }
}

async function pickStartDate(mid) {
  const body = el(`<div class="stack"><label class="field">Premier jour des règles<input type="date" class="sd" max="${C.data.today}" value="${addDays(C.data.today, -1)}"></label>
    <div class="small muted">Tu peux aussi saisir d'anciennes règles pour que les moyennes soient justes dès le départ.</div></div>`);
  const r = await modal({ title: '🩸 Début des règles', body, actions: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: () => body.querySelector('.sd').value || null }] });
  if (r) { await call('POST', `/cycle/${mid}/start`, { date: r }); await reload(); toast('🩸 Noté'); }
}

// ================================================================== événements (délégués depuis la vue Santé)
/** Retourne true si l'action a été prise en charge. */
export async function handleAction(b) {
  const a = b.dataset.act;
  if (!a || !(a.startsWith('dose-') || a.startsWith('trt-') || a.startsWith('cy-') || a.startsWith('ck-'))) return false;
  try {
    if (a === 'dose-take') { await setDose(b, 'taken'); toast('✅ Prise notée'); }
    else if (a === 'dose-undo') {
      if (await confirmBox('Annuler cette prise ?', 'Annuler la prise')) await setDose(b, 'undo');
    } else if (a === 'dose-more') await doseMore(b);
    else if (a === 'trt-new') await sheetTreatment();
    else if (a === 'trt-edit') await sheetTreatment(trt(b.dataset.id));
    else if (a === 'trt-stopped') { C.showStopped = !C.showStopped; redraw(); }
    else if (a === 'cy-enable') { await call('POST', '/cycle/profiles', { member_id: Number(b.dataset.m) }); await reload(); }
    else if (a === 'cy-start') { await call('POST', `/cycle/${b.dataset.m}/start`, {}); await reload(); toast('🩸 Noté. Prends soin de toi 💜'); }
    else if (a === 'cy-past') await pickPastStarts(Number(b.dataset.m));
    else if (a === 'cy-prob') b.closest('.card').querySelector('.fc-cap').textContent = b.dataset.t;
    else if (a === 'cy-start-other') await pickStartDate(Number(b.dataset.m));
    else if (a === 'cy-flow') {
      const mid = Number(b.dataset.m); const c = C.data.cycles.find((x) => x && x.member_id === mid);
      const e = c.days.find((d) => d.date === c.today);
      await call('PUT', `/cycle/${mid}/days/${c.today}`, { flow: Number(b.dataset.v), symptoms: e?.symptoms || [], note: e?.note || null });
      await reload();
    } else if (a === 'cy-day') await sheetDay(Number(b.dataset.m), b.dataset.d);
    else if (a === 'ck-open') await sheetCheckin(Number(b.dataset.m), b.dataset.d);
    else if (a === 'ck-metric') { C.ck.metric = b.dataset.v; saveCk(); redraw(); }
    else if (a === 'ck-range') { C.ck.range = Number(b.dataset.v); saveCk(); redraw(); }
    else if (a === 'cy-month') {
      const k = b.dataset.m; const c = C.data.cycles.find((x) => x && String(x.member_id) === k);
      const [y, m] = (C.month?.[k] || c.today.slice(0, 7)).split('-').map(Number);
      const d = new Date(y, m - 1 + Number(b.dataset.n), 15);
      C.month[k] = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      redraw();
    } else if (a === 'cy-disable') {
      const mid = Number(b.dataset.m);
      const v = await modal({ title: 'Arrêter le suivi du cycle', body: '<p>Les jours déjà notés peuvent être conservés (pour reprendre plus tard) ou effacés définitivement.</p>',
        actions: [{ label: 'Annuler', value: null }, { label: 'Effacer tout', cls: 'danger', value: 'purge' }, { label: 'Arrêter, garder', cls: 'primary', value: 'keep' }] });
      if (v) { await call('DELETE', `/cycle/profiles/${mid}${v === 'purge' ? '?purge=1' : ''}`); await reload(); }
    }
  } catch (e) { toast(e.message, true); }
  return true;
}
/** Réglages du cycle (selects / cases) */
export async function handleChange(t) {
  const k = t.dataset.cy; if (!k) return false;
  const v = t.type === 'checkbox' ? t.checked : k === 'private' ? t.value === '1' : k === 'checkin_time' ? t.value : Number(t.value);
  try { await call('PUT', `/cycle/profiles/${t.dataset.m}`, { [k]: v }); await reload(); toast('Enregistré ✓'); } catch (e) { toast(e.message, true); await reload(); }
  return true;
}

// ================================================================== page Aujourd'hui
export async function todayCard(box) {
  let d;
  try { d = await call('GET', '/today'); } catch { return; }
  const now = new Date().toTimeString().slice(0, 5);
  const todo = d.doses.filter((x) => x.status !== 'taken' && x.status !== 'skipped');
  const cyc = d.cycle;
  if (!d.doses.length && !cyc && !d.checkin) return;
  const chip = (cyc ? `<a class="cy-chip" href="#/sante?t=cycle">${cyc.in_period ? `🩸 Règles · jour ${cyc.period_day}` : cyc.late ? `🌸 Retard de ${cyc.late} j` : `🌸 Jour ${cyc.day_of_cycle} · règles ${inDays(cyc)}`}</a>` : '')
    + (d.checkin ? `<a class="cy-chip ck-chip" href="#/sante?t=cycle&bilan=${d.checkin.member_id}">📝 Mon bilan du jour</a>` : '');
  const n = el(`<div class="banner care-banner"><span class="emo">💊</span><div style="flex:1;min-width:0">
    ${d.doses.length ? `<b>${todo.length ? `${todo.length} prise${todo.length > 1 ? 's' : ''} à faire` : 'Toutes les prises sont faites ✅'}</b>` : ''}
    <div class="cb-list">${d.doses.map((x) => {
    const m = mem(x.member_id);
    const done = x.status === 'taken' || x.status === 'skipped';
    return `<span class="cb-item ${done ? 'done' : ''} ${!done && x.time <= now ? 'late' : ''}">${x.time} ${esc(x.emoji)} ${esc(x.name)}${m && m.id !== state.me?.member_id ? ` ${esc(m.avatar)}` : ''}
        ${done ? (x.status === 'taken' ? ' ✓' : ' ⏭️') : `<button class="btn small" data-t="${x.treatment_id}" data-time="${x.time}" data-date="${x.date}">✅</button>`}</span>`;
  }).join('')}${chip}</div></div><a class="btn small" href="#/sante?t=traitements">›</a></div>`);
  if (!d.doses.length) n.querySelector('.emo').textContent = '🌸';
  n.addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-t]'); if (!b) return;
    b.disabled = true;
    try {
      await call('POST', '/doses', { treatment_id: Number(b.dataset.t), date: b.dataset.date, time: b.dataset.time, status: 'taken' });
      toast('✅ Prise notée'); box.innerHTML = ''; todayCard(box);
    } catch (err) { toast(err.message, true); b.disabled = false; }
  });
  box.innerHTML = ''; box.appendChild(n);
}

// ================================================================== BILAN DU JOUR (énergie, moral, alimentation…)
const FACES = ['😫', '😕', '😐', '🙂', '😄'];
const GOOD = ['#dc2626', '#f97316', '#eab308', '#84cc16', '#16a34a'];
const GENDER = { energy: 'f', mood: 'm', food: 'f', sleep: 'm', stress: 'm', pain: 'fp' };
const PHASES = [['regles', '🩸', 'Règles'], ['apres', '🌱', 'Après les règles'], ['milieu', '✨', 'Mi-cycle'], ['avant', '🍂', 'Avant les règles']];
const metrics = () => C.data.metrics || [];
const metricOf = (k) => metrics().find((x) => x[0] === k) || metrics()[0];
/** Note ramenée à « 5 = bien » (le stress et les douleurs sont inversés). */
const goodness = (k, v) => (metricOf(k)[5] ? v : 6 - v);
const dBetween = (a, b) => Math.round((fromKey(b) - fromKey(a)) / 864e5);
const fmt1 = (v) => fmtNum(Math.round(v * 10) / 10);
const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

function ckTodayBtn(c, me) {
  const done = c.checkins.find((x) => x.date === c.today);
  if (!done) return `<button class="btn primary ck-btn" data-act="ck-open" data-m="${c.member_id}" data-d="${c.today}">📝 ${me ? 'Mon bilan' : 'Bilan'} du jour</button>`;
  const faces = metrics().filter(([k]) => done[k] != null).map(([k, e]) => `${e}${FACES[goodness(k, done[k]) - 1]}`).join(' ');
  return `<button class="btn ck-done" data-act="ck-open" data-m="${c.member_id}" data-d="${c.today}" title="Modifier le bilan">✓ ${faces || 'Bilan noté'}</button>`;
}

/** Phase du cycle d'un jour : règles, après les règles, mi-cycle (ovulation estimée ± 2 j), avant les règles. */
function phaseOf(c, k) {
  let i = -1;
  for (let j = 0; j < c.periods.length; j++) if (c.periods[j].start <= k) i = j;
  if (i < 0) return null;
  const per = c.periods[i];
  const next = c.periods[i + 1]?.start || (c.next_start > k ? c.next_start : null);
  const len = next ? dBetween(per.start, next) : c.avg_cycle;
  if (len > 50) return null; // pause, oubli de saisie… on ne devine pas
  const day = dBetween(per.start, k) + 1;
  if (k <= per.end) return 'regles';
  const ov = len - 14;
  if (Math.abs(day - ov) <= 2) return 'milieu';
  return day < ov ? 'apres' : 'avant';
}

function phaseStats(c) {
  const out = {};
  for (const [k] of metrics()) out[k] = { all: [], ...Object.fromEntries(PHASES.map(([p]) => [p, []])) };
  for (const ck of c.checkins) {
    const ph = phaseOf(c, ck.date);
    for (const [k] of metrics()) {
      if (ck[k] == null) continue;
      out[k].all.push(ck[k]);
      if (ph) out[k][ph].push(ck[k]);
    }
  }
  return out;
}

/** Petites phrases « tendances » : écarts nets d'une phase par rapport à la moyenne. */
function insights(c, st) {
  const res = [];
  for (const [k, e, l] of metrics()) {
    const all = mean(st[k].all);
    if (all == null || st[k].all.length < 10) continue;
    for (const [p, , pl] of PHASES) {
      const a = st[k][p];
      if (a.length < 3) continue;
      const d = mean(a) - all;
      if (Math.abs(d) < 0.5) continue;
      const g = GENDER[k];
      const adj = d > 0 ? { m: 'plus élevé', f: 'plus élevée', fp: 'plus fortes' }[g] : { m: 'plus bas', f: 'plus basse', fp: 'plus légères' }[g];
      const better = (d > 0) === !!metricOf(k)[5];
      res.push({ s: Math.abs(d), better, html: `${e} <b>${esc(l)}</b> ${adj} ${p === 'regles' ? 'pendant les règles' : p === 'milieu' ? 'en milieu de cycle' : esc(pl.toLowerCase())}
        <span class="muted">(${fmt1(mean(a))} contre ${fmt1(all)} en moyenne)</span>` });
    }
  }
  return res.sort((a, b) => b.s - a.s).slice(0, 4);
}

function checkinSection(c) {
  const today = c.today;
  const n = c.checkins.length;
  const st = phaseStats(c);
  const last7 = c.checkins.filter((x) => x.date > addDays(today, -7));
  const prev7 = c.checkins.filter((x) => x.date <= addDays(today, -7) && x.date > addDays(today, -14));
  const tiles = metrics().map(([k, e, l]) => {
    const a = mean(last7.map((x) => x[k]).filter((v) => v != null));
    const b = mean(prev7.map((x) => x[k]).filter((v) => v != null));
    let tr = '';
    if (a != null && b != null && Math.abs(a - b) >= 0.3) {
      const good = (a > b) === !!metricOf(k)[5];
      tr = `<span style="color:${good ? 'var(--ok)' : 'var(--warn)'}">${a > b ? '↗' : '↘'}</span>`;
    }
    return `<button class="ck-tile ${C.ck.metric === k ? 'on' : ''}" data-act="ck-metric" data-v="${k}">
      <span class="k">${e} ${esc(l)}</span><span class="v" ${a != null ? `style="color:${GOOD[Math.round(goodness(k, a)) - 1]}"` : ''}>${a != null ? fmt1(a) : '–'}${tr}</span></button>`;
  }).join('');
  const ins = insights(c, st);
  const cell = (k, a) => {
    if (a.length < 2) return '<td class="na">–</td>';
    const v = mean(a);
    return `<td style="--cc:${GOOD[Math.round(goodness(k, v)) - 1]}" title="${a.length} jour${a.length > 1 ? 's' : ''}">${fmt1(v)}</td>`;
  };
  const phaseN = PHASES.map(([p]) => c.checkins.filter((x) => phaseOf(c, x.date) === p).length);
  return `<section class="card ck-card"><div class="row" style="margin-bottom:8px"><h2>📈 Bilan quotidien</h2><span class="spacer"></span>
      <a class="btn small" href="/api/care/cycle/${c.member_id}/export.csv" download title="Export tableur">⬇️ CSV</a></div>
    ${n ? `<div class="small muted" style="margin-bottom:6px">Moyenne des 7 derniers jours (1 à 5) · touche un critère pour sa courbe</div>
      <div class="ck-tiles">${tiles}</div>
      <div class="row" style="margin:12px 0 4px;gap:8px"><b class="small">${esc(metricOf(C.ck.metric)[1])} ${esc(metricOf(C.ck.metric)[2])}</b><span class="spacer"></span>
        <div class="seg ck-range">${[[30, '30 j'], [90, '3 mois'], [180, '6 mois']].map(([v, l]) => `<button data-act="ck-range" data-v="${v}" class="${C.ck.range === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
      <div class="ck-chart" data-ck="${c.member_id}"></div>
      <div class="cal-legend small muted"><span><i class="lg f3"></i>règles</span><span><i class="lg avg"></i>moyenne sur 7 jours</span><span>${esc(metricOf(C.ck.metric)[3])} = 1 · ${esc(metricOf(C.ck.metric)[4])} = 5</span></div>
      <h3 style="margin:16px 0 6px">🌙 Selon la phase du cycle</h3>
      ${c.periods.length ? `<div class="ck-phase-wrap"><table class="ck-phase"><thead><tr><th></th>${PHASES.map(([, e, l], i) => `<th>${e}<div>${esc(l)}</div><small>${phaseN[i]} j</small></th>`).join('')}</tr></thead>
        <tbody>${metrics().map(([k, e, l]) => `<tr><th>${e} ${esc(l)}</th>${PHASES.map(([p]) => cell(k, st[k][p])).join('')}</tr>`).join('')}</tbody></table></div>
        ${ins.length ? `<div class="ck-ins">${ins.map((x) => `<div class="${x.better ? 'good' : 'bad'}">${x.html}</div>`).join('')}</div>`
    : `<div class="small muted" style="margin-top:8px">${n < 40 ? 'Les tendances apparaîtront après quelques semaines de bilans (idéalement 2 à 3 cycles).' : 'Pas d\'écart net selon la phase du cycle pour l\'instant.'}</div>`}`
    : '<div class="small muted">Note des règles pour voir les moyennes par phase du cycle.</div>'}
      <div class="small muted" style="margin-top:8px">${n} bilan${n > 1 ? 's' : ''} depuis le ${esc(short(c.checkins[0].date))}${(() => { const s = c.checkins.filter((x) => x.sport != null && x.date > addDays(today, -30)); return s.length ? ` · 🏃 activité physique ${s.filter((x) => x.sport).length} jour${s.filter((x) => x.sport).length > 1 ? 's' : ''} sur ${s.length} (30 j)` : ''; })()}. Mi-cycle = ovulation estimée, indicatif.</div>`
    : `<div class="empty small">Pas encore de bilan. Chaque soir, une notification propose de noter l'énergie, le moral, l'alimentation, le sommeil, le stress et les douleurs (20 secondes).
      Au fil des cycles, les courbes montrent les tendances selon la phase du cycle.<br><button class="btn primary small" style="margin-top:10px" data-act="ck-open" data-m="${c.member_id}" data-d="${today}">📝 Faire le premier bilan</button></div>`}
  </section>`;
}

/** Courbe d'un critère : points du jour, moyenne glissante sur 7 jours, règles en fond rose. */
export function drawCheckinChart(box) {
  const c = C.data?.cycles.find((x) => x && String(x.member_id) === box.dataset.ck);
  if (!c) return;
  const key = C.ck.metric; const days = C.ck.range;
  const color = mem(c.member_id)?.color || '#e11d48';
  const to = c.today; const from = addDays(to, -(days - 1));
  const W = Math.max(300, box.clientWidth); const Hh = 190;
  const P = { l: 26, r: 10, t: 10, b: 24 };
  const iw = W - P.l - P.r; const ih = Hh - P.t - P.b;
  const x = (k) => P.l + ((dBetween(from, k) + 0.5) / days) * iw;
  const y = (v) => P.t + (1 - (v - 0.6) / 4.8) * ih;
  const pts = c.checkins.filter((ck) => ck.date >= from && ck[key] != null).map((ck) => ({ k: ck.date, v: ck[key] }));
  let s = `<svg viewBox="0 0 ${W} ${Hh}" class="chart ckchart" xmlns="http://www.w3.org/2000/svg">`;
  const dw = iw / days;
  for (const per of c.periods) {
    if (per.end < from || per.start > to) continue;
    const a = per.start < from ? from : per.start; const b = per.end > to ? to : per.end;
    s += `<rect x="${x(a) - dw / 2}" y="${P.t}" width="${(dBetween(a, b) + 1) * dw}" height="${ih}" fill="#e11d48" opacity=".1" rx="3"/>`;
  }
  for (let v = 1; v <= 5; v++) {
    s += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)" opacity="${v === 3 ? 1 : 0.5}"/><text x="${P.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
  }
  // graduations : semaines (30 j) ou mois
  if (days <= 31) {
    for (let i = days - 1; i >= 0; i -= 7) { const k = addDays(from, i); s += `<text x="${x(k)}" y="${Hh - 7}" text-anchor="middle">${esc(fmtDay(k, { day: 'numeric', month: 'short' }))}</text>`; }
  } else {
    for (let k = `${addDays(from, 27).slice(0, 7)}-01`; k <= to; k = addDays(k, 32).slice(0, 7) + '-01') {
      if (k < from) continue;
      s += `<line x1="${x(k) - dw / 2}" x2="${x(k) - dw / 2}" y1="${P.t}" y2="${P.t + ih}" stroke="var(--line)" opacity=".6"/><text x="${x(k) + 2}" y="${Hh - 7}">${esc(fmtDay(k, { month: 'short' }))}</text>`;
    }
  }
  if (!pts.length) {
    s += `<text x="${P.l + iw / 2}" y="${P.t + ih / 2}" text-anchor="middle" style="font-size:13px">Aucun bilan sur la période</text></svg>`;
    box.innerHTML = s; return;
  }
  // moyenne glissante (7 jours), interrompue s'il manque plus de 4 jours
  const byDay = new Map(pts.map((p) => [p.k, p.v]));
  let d = ''; let lastK = null;
  for (const p of pts) {
    const w = []; for (let i = 0; i < 7; i++) { const v = byDay.get(addDays(p.k, -i)); if (v != null) w.push(v); }
    if (w.length < 2) continue;
    d += `${!lastK || dBetween(lastK, p.k) > 4 ? 'M' : 'L'}${x(p.k).toFixed(1)},${y(mean(w)).toFixed(1)}`;
    lastK = p.k;
  }
  if (d) s += `<path d="${d}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" opacity=".9"/>`;
  const r = days > 120 ? 2.5 : 3.5;
  pts.forEach((p) => { s += `<circle cx="${x(p.k)}" cy="${y(p.v)}" r="${r}" fill="${GOOD[goodness(key, p.v) - 1]}" opacity=".75"/>`; });
  s += '<g class="tip"></g></svg>';
  box.innerHTML = s;
  const svg = box.querySelector('svg'); const tip = svg.querySelector('.tip');
  const show = (ev) => {
    const rr = svg.getBoundingClientRect(); const px = ((ev.clientX - rr.left) / rr.width) * W;
    let best = null; let bd = 1e9;
    pts.forEach((p) => { const dd = Math.abs(x(p.k) - px); if (dd < bd) { bd = dd; best = p; } });
    if (!best || bd > 30) { tip.innerHTML = ''; return; }
    const ph = phaseOf(c, best.k); const st = c.periods.filter((pp) => pp.start <= best.k).at(-1);
    const label = `${FACES[goodness(key, best.v) - 1]} ${best.v}/5 · ${fmtDay(best.k, { weekday: 'short', day: 'numeric', month: 'short' })}${st ? ` · J${dBetween(st.start, best.k) + 1}` : ''}${ph === 'regles' ? ' 🩸' : ''}`;
    const w = label.length * 6.4 + 16;
    const bx = x(best.k); const by = y(best.v);
    const tx = Math.min(Math.max(bx - w / 2, 2), W - w - 2); const ty = by - 36 < 0 ? by + 12 : by - 36;
    tip.innerHTML = `<circle cx="${bx}" cy="${by}" r="7" fill="none" stroke="${color}" stroke-width="2"/><rect class="tip-bg" x="${tx}" y="${ty}" width="${w}" height="24" rx="8"/><text class="tip-tx" x="${tx + w / 2}" y="${ty + 16}" text-anchor="middle">${esc(label)}</text>`;
  };
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') show(e); });
  svg.addEventListener('pointerleave', () => { tip.innerHTML = ''; });
}

/** Jour de règles (noté, ou dans la période en cours) : la question des pertes n'est pas posée. */
function isPeriodDay(c, k) {
  if ((c.days.find((d) => d.date === k)?.flow || 0) >= 2 || (k === c.today && c.in_period)) return true;
  return c.periods.some((p) => k >= p.start && k <= p.end) || c.predicted.some((p) => p.current && k >= p.start && k <= p.end && c.in_period);
}

const dischargeText = (x) => {
  const d = C.data.discharge;
  const type = d.types.find((t) => t[0] === x.disch_type);
  const amount = d.amounts.find((a) => a[0] === x.disch_amount);
  const signs = (x.disch_signs || []).map((k) => d.signs.find((s) => s[0] === k)).filter(Boolean);
  return [type ? `${type[1]} ${type[2]}` : 'Pertes notées', amount && amount[1].toLowerCase(), ...signs.map((s) => s[2].toLowerCase())].filter(Boolean).join(' · ');
};

/** Historique des pertes hors règles, avec le jour du cycle pour repérer ce qui revient au même moment. */
function dischargeSection(c) {
  const list = c.checkins.filter((x) => x.disch).slice(-12).reverse();
  if (!list.length) return '';
  return `<section class="card"><h2 style="margin-bottom:8px">💧 Pertes hors règles</h2>
    ${list.map((x) => {
    const st = c.periods.filter((p) => p.start <= x.date).at(-1);
    return `<button class="ds-row" data-act="ck-open" data-m="${c.member_id}" data-d="${x.date}"><b class="small">${esc(fmtDay(x.date, { day: 'numeric', month: 'short' }))}</b>
        <span class="small muted">${st ? `J${dBetween(st.start, x.date) + 1}` : ''}</span><span class="small">${esc(dischargeText(x))}</span></button>`;
  }).join('')}
  </section>`;
}

/** Fiche « bilan du jour » : 6 notes en une touche chacune, activité physique, symptômes, note libre. */
async function sheetCheckin(mid, date) {
  const c = C.data.cycles.find((x) => x && x.member_id === mid);
  if (!c || c.hidden) return;
  if (date > c.today) return toast('Ce jour n\'est pas encore passé 🙂');
  const cur = c.checkins.find((x) => x.date === date) || {};
  const val = Object.fromEntries(metrics().map(([k]) => [k, cur[k] ?? null]));
  let sport = cur.sport ?? null;
  let disch = cur.disch ?? null;
  let dType = cur.disch_type ?? null;
  let dAmount = cur.disch_amount ?? null;
  let dSigns = [...(cur.disch_signs || [])];
  // hors règles seulement (ou si une réponse existe déjà pour ce jour)
  const askDisch = disch != null || !isPeriodDay(c, date);
  const dischargeHTML = () => {
    const d = C.data.discharge;
    const chip = (on, attr, label) => `<button type="button" class="chip small ${on ? 'on' : ''}" ${attr}>${label}</button>`;
    return `<div class="ck-row"><div class="ck-lbl"><b>💧 Des pertes ${date === c.today ? 'aujourd\'hui' : 'ce jour-là'}, hors règles ?</b></div>
        <div class="chips"><button type="button" class="chip ${disch === true ? 'on' : ''}" data-dy="1">Oui</button><button type="button" class="chip ${disch === false ? 'on' : ''}" data-dy="0">Non</button></div>
        ${disch ? `<div class="small muted ds-lbl">Type</div>
          <div class="chips">${d.types.map(([k, e, l]) => chip(dType === k, `data-dt="${k}"`, `${e} ${esc(l)}`)).join('')}</div>
          <div class="small muted ds-lbl">Abondance (facultatif)</div>
          <div class="chips">${d.amounts.map(([v, l]) => chip(dAmount === v, `data-da="${v}"`, esc(l))).join('')}</div>
          <div class="small muted ds-lbl">Signes associés (facultatif)</div>
          <div class="chips">${d.signs.map(([k, e, l]) => chip(dSigns.includes(k), `data-ds="${k}"`, `${e} ${esc(l)}`)).join('')}</div>
          ${dSigns.length || dType === 'jaunes' ? '<div class="small muted ds-lbl">Si cela persiste, un avis (médecin, sage-femme ou pharmacien) est utile.</div>' : ''}` : ''}</div>`;
  };
  let sym = [...(c.days.find((d) => d.date === date)?.symptoms || [])];
  const body = el('<div class="stack ck-form" style="gap:14px"></div>');
  const paint = () => {
    const note = body.querySelector('.ckn')?.value ?? cur.note ?? '';
    body.innerHTML = `${metrics().map(([k, e, l, lo, hi]) => `<div class="ck-row">
        <div class="ck-lbl"><b>${e} ${esc(l)}</b><span class="small muted">${val[k] ? esc(val[k] === 1 ? lo : val[k] === 5 ? hi : `${val[k]}/5`) : ''}</span></div>
        <div class="ck-scale">${[1, 2, 3, 4, 5].map((v) => `<button type="button" class="${val[k] === v ? 'on' : ''}" style="--cc:${GOOD[goodness(k, v) - 1]}" data-k="${k}" data-v="${v}" aria-label="${esc(l)} ${v} sur 5">${FACES[goodness(k, v) - 1]}</button>`).join('')}</div>
        <div class="ck-ends small muted"><span>${esc(lo)}</span><span>${esc(hi)}</span></div></div>`).join('')}
      <div class="ck-row"><div class="ck-lbl"><b>🏃 Activité physique</b></div>
        <div class="chips"><button type="button" class="chip ${sport === true ? 'on' : ''}" data-sp="1">Oui</button><button type="button" class="chip ${sport === false ? 'on' : ''}" data-sp="0">Non</button></div></div>
      ${askDisch ? dischargeHTML() : ''}
      <details ${sym.length ? 'open' : ''}><summary class="small muted">🩺 Symptômes${sym.length ? ` (${sym.length})` : ''}</summary>
        <div class="chips" style="margin-top:8px">${C.data.symptoms.map(([k, e, l]) => `<button type="button" class="chip small ${sym.includes(k) ? 'on' : ''}" data-s="${k}">${e} ${esc(l)}</button>`).join('')}</div></details>
      <label class="field">Note<input type="text" class="ckn" maxlength="500" value="${esc(note || '')}" placeholder="Ex. grosse journée au travail, apéro, migraine…"></label>`;
  };
  paint();
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-k],[data-sp],[data-s],[data-dy],[data-dt],[data-da],[data-ds]'); if (!b) return;
    if (b.dataset.dy) { const v = b.dataset.dy === '1'; disch = disch === v ? null : v; }
    else if (b.dataset.dt) dType = dType === b.dataset.dt ? null : b.dataset.dt;
    else if (b.dataset.da) { const v = Number(b.dataset.da); dAmount = dAmount === v ? null : v; }
    else if (b.dataset.ds) { const k = b.dataset.ds; dSigns = dSigns.includes(k) ? dSigns.filter((x) => x !== k) : [...dSigns, k]; }
    else if (b.dataset.k) { const v = Number(b.dataset.v); val[b.dataset.k] = val[b.dataset.k] === v ? null : v; }
    else if (b.dataset.sp) { const v = b.dataset.sp === '1'; sport = sport === v ? null : v; }
    else { const k = b.dataset.s; sym = sym.includes(k) ? sym.filter((x) => x !== k) : [...sym, k]; }
    const open = body.querySelector('details')?.open;
    paint();
    if (open) body.querySelector('details').open = true;
  });
  const exists = !!c.checkins.find((x) => x.date === date);
  const actions = [];
  if (exists) actions.push({ label: '🗑️', cls: 'danger left', onClick: async () => {
    if (!(await confirmBox('Effacer le bilan de ce jour ?'))) return false;
    await call('DELETE', `/cycle/${mid}/checkins/${date}`);
  } });
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    await call('PUT', `/cycle/${mid}/checkins/${date}`, { ...val, sport, symptoms: sym, note: body.querySelector('.ckn').value,
      ...(askDisch ? { disch, disch_type: dType, disch_amount: dAmount, disch_signs: dSigns } : {}) });
  } });
  const title = date === c.today ? '📝 Bilan du jour' : `📝 ${fmtDay(date, { weekday: 'long', day: 'numeric', month: 'long' })}`;
  const r = await modal({ title, body, actions });
  if (r) { await reload(); if (!exists) toast('📝 Bilan noté, merci 💜'); }
}

/** Ouverture depuis la notification : #/sante?t=cycle&bilan=<id membre> */
export function openPendingCheckin() {
  const p = new URLSearchParams(location.hash.split('?')[1] || '');
  const mid = Number(p.get('bilan'));
  if (!mid || !C.data || document.querySelector('.modal-back')) return;
  history.replaceState(null, '', '#/sante?t=cycle');
  sheetCheckin(mid, C.data.today).catch((e) => toast(e.message, true));
}
