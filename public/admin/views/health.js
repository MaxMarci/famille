// 🌡️ Santé — suivi de la fièvre et des prises de médicaments (ex-appli « Sick »)
import { state, el, esc, modal, confirmBox, toast, loadMembers, showActiveChip } from '../core.js';
import { loadCare, viewTreatments, viewCycle, memberPills, handleAction, handleChange, setRedraw, drawCheckinChart, openPendingCheckin } from './care.js';

const H = 3600e3;
const RANGES = { '24h': 24 * H, '3j': 72 * H, '7j': 168 * H, '30j': 720 * H };
const METHODS = ['Frontal', 'Auriculaire', 'Rectal', 'Axillaire', 'Buccal'];
const COLORS = ['#0ea5e9', '#38bdf8', '#f97316', '#fb923c', '#a855f7', '#84cc16', '#14b8a6', '#e11d48', '#eab308', '#64748b'];

// ------------------------------------------------------------------ état (survit aux changements d'onglet)
const S = {
  data: readLS('sante_cache', null),
  queue: readLS('sante_queue', []),
  range: localStorage.getItem('sante_range') || '24h',
  journalMember: 'all',
  gmode: localStorage.getItem('sante_gmode') || 'poids',
};
function readLS(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }
function saveCache() { try { localStorage.setItem('sante_cache', JSON.stringify(S.data)); } catch { /* quota */ } }
const saveQueue = () => localStorage.setItem('sante_queue', JSON.stringify(S.queue));

// ------------------------------------------------------------------ formats
const fmtTime = (d) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const sameDay = (a, b) => a.toDateString() === b.toDateString();
function fmtDayH(d) {
  const x = new Date(d);
  if (sameDay(x, new Date())) return 'aujourd\'hui';
  if (sameDay(x, new Date(Date.now() - 864e5))) return 'hier';
  return x.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}
function fmtDT(d) {
  const x = new Date(d);
  if (sameDay(x, new Date())) return fmtTime(x);
  if (sameDay(x, new Date(Date.now() - 864e5))) return `hier ${fmtTime(x)}`;
  return `${x.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} ${fmtTime(x)}`;
}
function ago(d) {
  const m = Math.round((Date.now() - new Date(d)) / 60000);
  if (m < 1) return 'à l\'instant';
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`;
  return `il y a ${Math.floor(h / 24)} j`;
}
function dur(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(m / 60);
  return h ? `${h} h${String(m % 60).padStart(2, '0')}` : `${m} min`;
}
const toLocalInput = (d) => { const x = new Date(d); x.setMinutes(x.getMinutes() - x.getTimezoneOffset()); return x.toISOString().slice(0, 16); };
const fromLocalInput = (s) => new Date(s).toISOString();
const fmtNum = (v) => (v == null ? '' : String(v).replace('.', ','));
const parseNum = (s) => { const v = String(s ?? '').replace(',', '.').trim(); return v === '' ? null : Number(v); };
function age(birth) {
  if (!birth) return '';
  const b = new Date(birth); const n = new Date();
  let months = (n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth();
  if (n.getDate() < b.getDate()) months--;
  return months < 24 ? `${months} mois` : `${Math.floor(months / 12)} ans`;
}
export function tempInfo(v) {
  if (v == null) return { c: 'var(--muted)', l: '' };
  if (v < 35.5) return { c: '#3b82f6', l: 'Hypothermie' };
  if (v < 37.5) return { c: '#16a34a', l: 'Normale' };
  if (v < 38) return { c: '#ca8a04', l: 'Fébricule' };
  if (v < 39) return { c: '#ea580c', l: 'Fièvre' };
  if (v < 40) return { c: '#dc2626', l: 'Forte fièvre' };
  return { c: '#9f1239', l: 'Très forte fièvre' };
}

// ------------------------------------------------------------------ données
const byId = (arr, id) => arr.find((x) => String(x.id) === String(id));
const member = (id) => byId(S.data.members, id);
const med = (id) => byId(S.data.medications, id);
const activeMeds = () => S.data.medications.filter((m) => !m.archived);
const memberTemps = (id) => S.data.temperatures.filter((t) => String(t.member_id) === String(id));
const memberIntakes = (id) => S.data.intakes.filter((t) => String(t.member_id) === String(id));
const memberGrowth = (id) => (S.data.growth || []).filter((g) => String(g.member_id) === String(id));
const sortGrowth = () => S.data.growth.sort((a, b) => a.measured_on.localeCompare(b.measured_on) || a.id - b.id);
const firstName = (email) => { const n = (email || '').split('@')[0].split('.')[0]; return n ? n[0].toUpperCase() + n.slice(1) : ''; };

class NetErr extends Error {}
async function call(method, url, body) {
  let r;
  try {
    r = await fetch(`/api/health${url}`, {
      method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch { throw new NetErr('Hors ligne'); }
  if (r.status === 401) { location.href = '/login'; throw new Error('Session expirée'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Erreur ${r.status}`);
  return j;
}

let rerender = () => {};
async function loadState() {
  S.data = await call('GET', `/state?days=${S.range === '30j' ? 60 : 45}`);
  S.data.growth = S.data.growth || [];
  applyQueueLocally();
  saveCache();
  rerender();
}
function applyQueueLocally() {
  if (!S.data) return;
  for (const k of ['temperatures', 'intakes']) S.data[k] = S.data[k].filter((x) => !x._pending);
  S.queue.forEach((q, i) => S.data[q.kind].push({ ...q.body, id: `q${i}`, _pending: true, created_by: state.me?.email }));
  for (const k of ['temperatures', 'intakes']) S.data[k].sort((a, b) => a.taken_at.localeCompare(b.taken_at));
}
// Création avec file d'attente hors-ligne (mesures et prises uniquement)
async function create(kind, body) {
  try {
    const row = await call('POST', `/${kind}`, body);
    S.data[kind].push(row);
    if (row.taken_at) S.data[kind].sort((a, b) => a.taken_at.localeCompare(b.taken_at));
    if (kind === 'growth') sortGrowth();
    saveCache(); rerender();
    return row;
  } catch (e) {
    if (!(e instanceof NetErr) || !['temperatures', 'intakes'].includes(kind)) throw e;
    S.queue.push({ kind, body: { ...body, taken_at: body.taken_at || new Date().toISOString() } });
    saveQueue(); applyQueueLocally(); saveCache(); rerender();
    toast('Hors ligne : enregistré sur le téléphone, envoi au retour du réseau');
    return null;
  }
}
let flushing = false;
async function flushQueue() {
  if (flushing || !S.queue.length) return;
  flushing = true;
  try {
    while (S.queue.length) {
      await call('POST', `/${S.queue[0].kind}`, S.queue[0].body);
      S.queue.shift(); saveQueue();
    }
    toast('Saisies hors-ligne envoyées ✓');
  } catch { /* on réessaiera */ }
  flushing = false;
  loadState().catch(() => {});
}
async function update(kind, id, body) {
  const row = await call('PUT', `/${kind}/${id}`, body);
  const arr = S.data[kind]; const i = arr.findIndex((x) => x.id === row.id);
  if (i >= 0) arr[i] = { ...arr[i], ...row }; else arr.push(row);
  if (kind === 'growth') sortGrowth();
  saveCache(); rerender();
}
async function remove(kind, id) { await call('DELETE', `/${kind}/${id}`); await loadState(); }

/** Médicaments pris récemment : dernière prise, nb sur 24 h, prochaine prise possible. */
function medStatus(memberId, withinH = 48) {
  const now = Date.now();
  const out = new Map();
  for (const it of memberIntakes(memberId)) {
    const t = new Date(it.taken_at).getTime();
    if (now - t > withinH * H) continue;
    const m = med(it.medication_id); if (!m) continue;
    const s = out.get(m.id) || { med: m, last: 0, count24: 0 };
    if (t > s.last) s.last = t;
    if (now - t <= 24 * H) s.count24++;
    out.set(m.id, s);
  }
  for (const s of out.values()) {
    s.next = s.med.min_interval_h ? s.last + s.med.min_interval_h * H : null;
    s.ready = !s.next || s.next <= now;
  }
  return [...out.values()].sort((a, b) => b.last - a.last);
}

// ------------------------------------------------------------------ graphique SVG
function chartSVG({ temps, intakes, from, to, width = 360, height = 240, spark = false, color }) {
  const W = width; const Hh = height;
  const P = spark ? { l: 2, r: 2, t: 4, b: 4 } : { l: 34, r: 12, t: 14, b: 54 };
  const iw = W - P.l - P.r; const ih = Hh - P.t - P.b;
  const vals = temps.map((t) => t.value);
  let ymin = Math.min(36, ...vals) - (spark ? 0.2 : 0.3);
  let ymax = Math.max(spark ? 38.5 : 39.5, ...vals) + (spark ? 0.2 : 0.3);
  if (!spark) { ymin = Math.floor(ymin * 2) / 2; ymax = Math.ceil(ymax * 2) / 2; }
  const x = (t) => P.l + ((new Date(t).getTime() - from) / (to - from)) * iw;
  const y = (v) => P.t + (1 - (v - ymin) / (ymax - ymin)) * ih;
  const id = `g${Math.random().toString(36).slice(2, 8)}`;
  let s = `<svg viewBox="0 0 ${W} ${Hh}" class="${spark ? 'spark' : 'chart'}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
    <defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="${color}" stop-opacity=".28"/><stop offset="100%" stop-color="${color}" stop-opacity="0"/></linearGradient>
    <clipPath id="c${id}"><rect x="${P.l}" y="0" width="${iw}" height="${Hh}"/></clipPath></defs>`;
  const y38 = y(38);
  s += `<rect x="${P.l}" y="${P.t}" width="${iw}" height="${Math.max(0, y38 - P.t)}" fill="#ef4444" opacity="${spark ? 0.06 : 0.07}"/>`;
  if (!spark) {
    for (let v = Math.ceil(ymin); v <= ymax; v += 1) {
      s += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${P.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${v}°</text>`;
    }
    s += `<line x1="${P.l}" x2="${W - P.r}" y1="${y38}" y2="${y38}" stroke="#ef4444" stroke-dasharray="4 4" stroke-width="1.2" opacity=".7"/>`;
    const span = to - from;
    const step = span <= 26 * H ? 4 * H : span <= 80 * H ? 12 * H : span <= 8 * 24 * H ? 24 * H : 5 * 24 * H;
    const first = new Date(from); first.setMinutes(0, 0, 0);
    if (step >= 24 * H) first.setHours(0); else first.setHours(Math.ceil(first.getHours() / (step / H)) * (step / H));
    for (let t = first.getTime(); t <= to; t += step) {
      if (t < from) continue;
      const xx = x(t); const d = new Date(t);
      const lbl = step >= 24 * H ? d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })
        : d.getHours() === 0 ? d.toLocaleDateString('fr-FR', { weekday: 'short' }) : `${d.getHours()}h`;
      s += `<line x1="${xx}" x2="${xx}" y1="${P.t}" y2="${P.t + ih}" stroke="var(--line)" opacity="${d.getHours() === 0 ? 1 : 0.5}"/><text x="${xx}" y="${P.t + ih + 13}" text-anchor="middle">${lbl}</text>`;
    }
    if (Date.now() <= to) s += `<line x1="${x(Date.now())}" x2="${x(Date.now())}" y1="${P.t}" y2="${P.t + ih}" stroke="var(--text)" opacity=".25"/>`;
    const lastX = [-99, -99];
    intakes.forEach((it) => {
      const m = med(it.medication_id); if (!m) return;
      const xx = x(it.taken_at);
      if (xx < P.l - 1 || xx > W - P.r + 1) return;
      const row = xx - lastX[0] > 18 ? 0 : 1; lastX[row] = xx;
      const yy = P.t + ih + 26 + row * 16;
      s += `<line x1="${xx}" x2="${xx}" y1="${P.t}" y2="${yy - 7}" stroke="${m.color}" stroke-width="1.5" stroke-dasharray="2 3" opacity=".75"/>
        <circle cx="${xx}" cy="${yy}" r="7" fill="${m.color}"/><text x="${xx}" y="${yy + 3.5}" text-anchor="middle" class="pin">${esc(m.name[0])}</text>`;
    });
  }
  const pts = temps.filter((t) => { const tt = new Date(t.taken_at).getTime(); return tt >= from - 6 * H && tt <= to; });
  if (pts.length) {
    const d = pts.map((t, i) => `${i ? 'L' : 'M'}${x(t.taken_at).toFixed(1)},${y(t.value).toFixed(1)}`).join('');
    s += `<g clip-path="url(#c${id})">`;
    if (pts.length > 1) s += `<path d="${d}L${x(pts.at(-1).taken_at)},${P.t + ih}L${x(pts[0].taken_at)},${P.t + ih}Z" fill="url(#${id})"/>`;
    s += `<path d="${d}" fill="none" stroke="${color}" stroke-width="${spark ? 2 : 2.5}" stroke-linejoin="round" stroke-linecap="round" ${spark ? 'vector-effect="non-scaling-stroke"' : ''}/>`;
    if (!spark) pts.forEach((t) => { s += `<circle cx="${x(t.taken_at)}" cy="${y(t.value)}" r="4.5" fill="${tempInfo(t.value).c}" stroke="var(--bg2)" stroke-width="2"/>`; });
    if (spark && pts.length === 1) s += `<circle cx="${x(pts[0].taken_at)}" cy="${y(pts[0].value)}" r="3" fill="${color}"/>`;
    s += '</g>';
  } else if (!spark) {
    s += `<text x="${P.l + iw / 2}" y="${P.t + ih / 2}" text-anchor="middle" style="font-size:13px">Aucune mesure sur la période</text>`;
  }
  return { svg: `${s}<g class="tip"></g></svg>`, pts, x, y, W };
}
function attachChartTip(container, c) {
  const svg = container.querySelector('svg'); if (!svg || !c.pts.length) return;
  const tip = svg.querySelector('.tip');
  const show = (ev) => {
    const r = svg.getBoundingClientRect();
    const px = ((ev.clientX - r.left) / r.width) * c.W;
    let best = null; let bd = 1e9;
    c.pts.forEach((p) => { const dd = Math.abs(c.x(p.taken_at) - px); if (dd < bd) { bd = dd; best = p; } });
    if (!best || bd > 40) { tip.innerHTML = ''; return; }
    const bx = c.x(best.taken_at); const by = c.y(best.value);
    const label = `${fmtNum(best.value.toFixed(1))}° · ${fmtDT(best.taken_at)}`;
    const w = label.length * 6.6 + 16;
    const tx = Math.min(Math.max(bx - w / 2, 2), c.W - w - 2);
    const ty = by - 36 < 0 ? by + 12 : by - 36;
    tip.innerHTML = `<circle cx="${bx}" cy="${by}" r="8" fill="none" stroke="${tempInfo(best.value).c}" stroke-width="2"/>
      <rect class="tip-bg" x="${tx}" y="${ty}" width="${w}" height="24" rx="8"/><text class="tip-tx" x="${tx + w / 2}" y="${ty + 16}" text-anchor="middle">${label}</text>`;
  };
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') show(e); });
  svg.addEventListener('pointerleave', () => { tip.innerHTML = ''; });
}

// ------------------------------------------------------------------ croissance (poids / taille / IMC)
const DAY = 864e5;
const dayMs = (k) => new Date(`${k}T12:00:00`).getTime();
const lastOf = (memberId, field) => memberGrowth(memberId).filter((g) => g[field] != null).at(-1) || null;
function ageAt(birth, k) {
  if (!birth) return '';
  const b = new Date(`${birth}T12:00:00`); const n = new Date(`${k}T12:00:00`);
  let months = (n.getFullYear() - b.getFullYear()) * 12 + n.getMonth() - b.getMonth();
  if (n.getDate() < b.getDate()) months--;
  if (months < 0) return '';
  if (months < 24) return `${months} mois`;
  const y = Math.floor(months / 12); const mo = months % 12;
  return mo ? `${y} ans ${mo} mois` : `${y} ans`;
}
const isAdult = (m) => (m.birthdate ? (Date.now() - dayMs(m.birthdate)) / (365.25 * DAY) >= 18 : m.role === 'parent');
/** Taille connue au moment d'une mesure : même ligne, sinon la mesure de taille la plus proche (± 4 mois). */
function heightNear(list, k) {
  let best = null; let bd = 1e18;
  for (const g of list) {
    if (g.height_cm == null) continue;
    const d = Math.abs(dayMs(g.measured_on) - dayMs(k));
    if (d < bd) { bd = d; best = g; }
  }
  return best && bd <= 122 * DAY ? best.height_cm : null;
}
export function bmi(w, hCm) { return w && hCm ? w / ((hCm / 100) ** 2) : null; }
function growthSeries(m, mode) {
  const list = memberGrowth(m.id);
  if (mode === 'taille') return list.filter((g) => g.height_cm != null).map((g) => ({ k: g.measured_on, v: g.height_cm, g }));
  if (mode === 'imc') {
    return list.filter((g) => g.weight_kg != null).map((g) => {
      const h = g.height_cm ?? heightNear(list, g.measured_on);
      return h ? { k: g.measured_on, v: bmi(g.weight_kg, h), g } : null;
    }).filter(Boolean);
  }
  return list.filter((g) => g.weight_kg != null).map((g) => ({ k: g.measured_on, v: g.weight_kg, g }));
}
const GMODES = { poids: { l: 'Poids', u: 'kg', d: 1 }, taille: { l: 'Taille', u: 'cm', d: 1 }, imc: { l: 'IMC', u: '', d: 1 } };
const fmtV = (v, d = 1) => fmtNum(Number(v.toFixed(d)));
/** Évolution sur ~6 mois à 1 an : « +3,5 cm en 7 mois » */
function evolution(series, unit) {
  if (series.length < 2) return '';
  const last = series.at(-1);
  const ref = [...series].reverse().find((p) => dayMs(last.k) - dayMs(p.k) >= 150 * DAY) || series[0];
  if (ref === last) return '';
  const months = Math.max(1, Math.round((dayMs(last.k) - dayMs(ref.k)) / (30.44 * DAY)));
  const d = last.v - ref.v;
  return `${d >= 0 ? '+' : '−'}${fmtV(Math.abs(d))} ${unit} en ${months < 24 ? `${months} mois` : `${Math.round(months / 12)} ans`}`;
}
function growthCard(m, compact = false) {
  const lw = lastOf(m.id, 'weight_kg'); const lh = lastOf(m.id, 'height_cm');
  const b = lw && (lw.height_cm ?? heightNear(memberGrowth(m.id), lw.measured_on));
  const imc = lw && b ? bmi(lw.weight_kg, b) : null;
  const sw = growthSeries(m, 'poids'); const sh = growthSeries(m, 'taille');
  const n = memberGrowth(m.id).length;
  return `<section class="card growth-card" style="--mc:${m.color}">
    <div class="row" style="margin-bottom:10px">${compact ? `<a href="#/sante?m=${m.id}" class="g-who"><span class="hm-emoji" style="width:40px;height:40px;font-size:1.4rem">${esc(m.avatar)}</span><b>${esc(m.name)}</b></a>` : '<h2>📏 Croissance</h2>'}
      <span class="spacer"></span><button class="btn small primary" data-act="growth-add" data-m="${m.id}">＋ Mesure</button></div>
    <div class="g-stats">
      <div><div class="k">Poids</div><div class="v">${lw ? `${fmtV(lw.weight_kg)}<small> kg</small>` : '–'}</div><div class="e">${evolution(sw, 'kg')}</div></div>
      <div><div class="k">Taille</div><div class="v">${lh ? `${fmtV(lh.height_cm)}<small> cm</small>` : '–'}</div><div class="e">${evolution(sh, 'cm')}</div></div>
      <div><div class="k">IMC</div><div class="v">${imc ? fmtV(imc) : '–'}</div><div class="e">${imc && isAdult(m) ? bmiLabel(imc) : ''}</div></div>
    </div>
    ${n ? `<div class="seg" style="margin:12px 0 6px">${Object.entries(GMODES).map(([k, x]) => `<button data-act="gmode" data-g="${k}" class="${S.gmode === k ? 'on' : ''}">${x.l}</button>`).join('')}</div>
      <div data-growth="${m.id}" class="g-chart"></div>
      ${S.gmode === 'imc' && !isAdult(m) ? '<div class="small muted" style="padding:2px 4px 6px">Chez l\'enfant, l\'IMC s\'interprète avec les courbes de corpulence du carnet de santé (selon l\'âge et le sexe). Le médecin fait ce suivi.</div>' : ''}
      ${compact ? '' : `<div class="g-list">${memberGrowth(m.id).slice().reverse().map((g) => `<div class="list-row clickable" data-act="growth-edit" data-id="${g.id}">
        <span class="h-ic" style="background:color-mix(in srgb, ${m.color} 18%, transparent)">📏</span>
        <div style="flex:1;min-width:0"><b>${[g.weight_kg != null ? `${fmtV(g.weight_kg)} kg` : '', g.height_cm != null ? `${fmtV(g.height_cm)} cm` : ''].filter(Boolean).join(' · ')}</b>
          <div class="small muted ellipsis">${[ageAt(m.birthdate, g.measured_on), g.note].filter(Boolean).map(esc).join(' · ')}</div></div>
        <span class="h-time">${new Date(dayMs(g.measured_on)).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}</span></div>`).join('')}</div>`}`
    : `<div class="empty small">Aucune mesure. Ajoute le poids et la taille (carnet de santé, visite chez le médecin…) pour voir les courbes.${m.weight_kg ? `<br>Poids actuel enregistré : ${fmtNum(m.weight_kg)} kg` : ''}</div>`}
  </section>`;
}
function bmiLabel(v) {
  if (v < 18.5) return 'Maigreur';
  if (v < 25) return 'Corpulence normale';
  if (v < 30) return 'Surpoids';
  return 'Obésité';
}
function viewGrowthAll() {
  const list = S.data.members.filter((m) => m.growth_tracking);
  return `<div class="grid grid-2">${list.map((m) => growthCard(m, true)).join('')}</div>
    <p class="small muted" style="text-align:center;margin-top:16px">Profils suivis : réglable dans « Médicaments & réglages ». Touchez un prénom pour l'historique complet.</p>`;
}
function drawGrowth(box) {
  const m = member(box.dataset.growth); if (!m) return;
  const mode = S.gmode; const conf = GMODES[mode];
  const pts = growthSeries(m, mode);
  const W = Math.max(300, box.clientWidth); const Hh = 200;
  const P = { l: 38, r: 14, t: 12, b: 26 };
  const iw = W - P.l - P.r; const ih = Hh - P.t - P.b;
  if (!pts.length) { box.innerHTML = `<div class="empty small">Pas encore de ${conf.l.toLowerCase()} enregistré${mode === 'taille' ? 'e' : ''}${mode === 'imc' ? ' (il faut un poids et une taille)' : ''}</div>`; return; }
  const now = Date.now();
  let from = Math.min(dayMs(pts[0].k), now - 180 * DAY); const to = Math.max(now, dayMs(pts.at(-1).k)) + 15 * DAY;
  from -= 15 * DAY;
  const vals = pts.map((p) => p.v);
  let lo = Math.min(...vals); let hi = Math.max(...vals);
  const adultBmi = mode === 'imc' && isAdult(m);
  if (adultBmi) { lo = Math.min(lo, 17); hi = Math.max(hi, 31); }
  const padV = Math.max((hi - lo) * 0.15, mode === 'taille' ? 3 : 1);
  lo -= padV; hi += padV;
  const step = niceStep((hi - lo) / 4);
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const x = (t) => P.l + ((t - from) / (to - from)) * iw;
  const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * ih;
  let s = `<svg viewBox="0 0 ${W} ${Hh}" class="chart gchart" xmlns="http://www.w3.org/2000/svg">`;
  if (adultBmi) {
    [[lo, 18.5, '#3b82f6'], [18.5, 25, '#16a34a'], [25, 30, '#ca8a04'], [30, hi, '#dc2626']].forEach(([a, b, c]) => {
      const y1 = y(Math.min(b, hi)); const y2 = y(Math.max(a, lo));
      if (y2 > y1) s += `<rect x="${P.l}" y="${y1}" width="${iw}" height="${y2 - y1}" fill="${c}" opacity=".07"/>`;
    });
  }
  for (let v = lo; v <= hi + 1e-9; v += step) s += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(--line)"/><text x="${P.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${fmtNum(+v.toFixed(1))}</text>`;
  // graduations : années ou trimestres
  const spanY = (to - from) / (365.25 * DAY);
  const d0 = new Date(from); d0.setDate(1); d0.setHours(12, 0, 0, 0);
  const monthStep = spanY > 4 ? 12 : spanY > 1.5 ? 6 : 3;
  d0.setMonth(Math.ceil(d0.getMonth() / monthStep) * monthStep);
  for (const d = d0; d.getTime() <= to; d.setMonth(d.getMonth() + monthStep)) {
    const xx = x(d.getTime());
    const lbl = d.getMonth() === 0 ? String(d.getFullYear()) : d.toLocaleDateString('fr-FR', { month: 'short' });
    s += `<line x1="${xx}" x2="${xx}" y1="${P.t}" y2="${P.t + ih}" stroke="var(--line)" opacity="${d.getMonth() === 0 ? 1 : 0.45}"/><text x="${xx}" y="${Hh - 8}" text-anchor="middle">${lbl}</text>`;
  }
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(dayMs(p.k)).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  if (pts.length > 1) s += `<path d="${d}" fill="none" stroke="${m.color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
  pts.forEach((p) => { s += `<circle cx="${x(dayMs(p.k))}" cy="${y(p.v)}" r="4.5" fill="${m.color}" stroke="var(--bg2)" stroke-width="2"/>`; });
  s += '<g class="tip"></g></svg>';
  box.innerHTML = s;
  const svg = box.querySelector('svg'); const tip = svg.querySelector('.tip');
  const show = (ev) => {
    const r = svg.getBoundingClientRect(); const px = ((ev.clientX - r.left) / r.width) * W;
    let best = null; let bd = 1e9;
    pts.forEach((p) => { const dd = Math.abs(x(dayMs(p.k)) - px); if (dd < bd) { bd = dd; best = p; } });
    if (!best || bd > 40) { tip.innerHTML = ''; return; }
    const bx = x(dayMs(best.k)); const by = y(best.v);
    const label = `${fmtV(best.v)}${conf.u ? ` ${conf.u}` : ''} · ${new Date(dayMs(best.k)).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: '2-digit' })}${m.birthdate ? ` · ${ageAt(m.birthdate, best.k)}` : ''}`;
    const w = label.length * 6.4 + 16;
    const tx = Math.min(Math.max(bx - w / 2, 2), W - w - 2); const ty = by - 36 < 0 ? by + 12 : by - 36;
    tip.innerHTML = `<circle cx="${bx}" cy="${by}" r="8" fill="none" stroke="${m.color}" stroke-width="2"/><rect class="tip-bg" x="${tx}" y="${ty}" width="${w}" height="24" rx="8"/><text class="tip-tx" x="${tx + w / 2}" y="${ty + 16}" text-anchor="middle">${esc(label)}</text>`;
  };
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointermove', (e) => { if (e.buttons || e.pointerType === 'mouse') show(e); });
  svg.addEventListener('pointerleave', () => { tip.innerHTML = ''; });
}
function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw)); const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

// ------------------------------------------------------------------ vue
export default async function health(view) {
  const params = () => new URLSearchParams(location.hash.split('?')[1] || '');
  rerender = () => { if (!document.querySelector('.modal-back')) draw(); };
  setRedraw(() => rerender());
  const refreshCare = () => loadCare().then(() => rerender()).catch(() => {});

  if (!S.data) view.innerHTML = '<div class="empty"><span class="big">🌡️</span>Chargement…</div>';
  else { applyQueueLocally(); draw(); }
  try { await loadState(); } catch (e) { if (!S.data) throw e; toast('Hors ligne : dernières données connues', true); }
  flushQueue();
  refreshCare();

  function draw() {
    if (!S.data) return;
    const p = params();
    const mid = p.get('m');
    const tab = p.get('t') || 'famille';
    const scroll = window.scrollY;
    let h = `<div class="page-head">
      <div><h1>${mid && member(mid) ? `<a href="#/sante" class="back-link" aria-label="Retour">‹</a> ${esc(member(mid).avatar)} ${esc(member(mid).name)}` : '🌡️ Santé'}</h1>
        <div class="muted small">${!navigator.onLine ? '📴 Hors ligne · ' : ''}${S.queue.length ? `${S.queue.length} saisie(s) en attente · ` : ''}Fièvre, médicaments, traitements et cycle</div></div>
      <div class="actions">
        <button class="btn primary" data-act="temp" data-m="${mid || ''}">🌡️ Température</button>
        <button class="btn primary med-btn" data-act="intake" data-m="${mid || ''}">💊 Médicament</button>
      </div></div>`;
    if (mid && member(mid)) h += viewMember(member(mid));
    else {
      h += `<div class="chips chips-scroll" style="margin-bottom:16px">
        ${[['famille', '👪 Famille'], ['traitements', '💊 Traitements'], ['cycle', '🌸 Cycle'], ...(S.data.members.some((m) => m.growth_tracking) ? [['croissance', '📏 Croissance']] : []), ['journal', '📋 Journal'], ['meds', '⚙️ Médicaments & réglages']].map(([k, l]) =>
    `<a class="chip ${tab === k ? 'on' : ''}" href="#/sante?t=${k}" style="text-decoration:none;color:inherit;padding:6px 12px">${l}</a>`).join('')}</div>`;
      h += tab === 'journal' ? viewJournal() : tab === 'meds' ? viewMeds() : tab === 'croissance' ? viewGrowthAll()
        : tab === 'traitements' ? viewTreatments() : tab === 'cycle' ? viewCycle() : viewHome();
    }
    view.innerHTML = `<div class="health">${h}</div>`;
    showActiveChip(view);
    view.querySelectorAll('[data-chart]').forEach(drawChart);
    view.querySelectorAll('[data-spark]').forEach(drawSpark);
    view.querySelectorAll('[data-growth]').forEach(drawGrowth);
    view.querySelectorAll('[data-ck]').forEach(drawCheckinChart);
    openPendingCheckin();
    window.scrollTo(0, draw.last === location.hash ? scroll : 0);
    draw.last = location.hash;
  }

  // ---------- accueil : une carte par membre
  function viewHome() {
    const rows = S.data.members.map((m) => {
      const last = memberTemps(m.id).at(-1);
      const recent = last && Date.now() - new Date(last.taken_at) < 36 * H;
      const meds = medStatus(m.id, 36).length;
      return { m, last, active: recent || meds > 0, score: recent ? last.value : 0 };
    });
    // les malades en premier, puis l'ordre habituel
    rows.sort((a, b) => (b.active - a.active) || (b.score - a.score) || (a.m.position - b.m.position));
    return `<div class="grid grid-2">${rows.map(({ m, last }) => memberCard(m, last)).join('')}</div>
      <p class="small muted" style="text-align:center;margin-top:20px">Outil de suivi uniquement. En cas de doute, appelle le médecin ou le 15.</p>`;
  }
  function memberCard(m, last) {
    const ti = tempInfo(last?.value);
    const prev = last ? memberTemps(m.id).at(-2) : null;
    let trend = '';
    if (prev && new Date(last.taken_at) - new Date(prev.taken_at) < 12 * H) {
      const d = last.value - prev.value;
      trend = d >= 0.25 ? ' ↗' : d <= -0.25 ? ' ↘' : ' →';
    }
    const pills = memberPills(m.id) + medStatus(m.id, 36).map((s) => (s.ready
      ? `<span class="med-pill ready" style="--pc:${s.med.color}"><i></i>${esc(s.med.name)} · possible</span>`
      : `<span class="med-pill" style="--pc:${s.med.color}"><i></i>${esc(s.med.name)} · dès ${fmtTime(s.next)}</span>`)).join('');
    const lh = m.growth_tracking ? lastOf(m.id, 'height_cm') : null;
    const sub = [age(m.birthdate), lh ? `${fmtNum(lh.height_cm)} cm` : '', m.weight_kg ? `${fmtNum(m.weight_kg)} kg` : ''].filter(Boolean).join(' · ');
    return `<article class="card hm-card" style="--mc:${m.color}">
      <a href="#/sante?m=${m.id}" class="hm-head">
        <span class="hm-emoji">${esc(m.avatar)}</span>
        <span style="flex:1;min-width:0"><b class="hm-name">${esc(m.name)}</b><div class="small muted">${sub || '&nbsp;'}</div></span>
        <span class="hm-temp">${last ? `<span class="v" style="color:${ti.c}">${fmtNum(last.value.toFixed(1))}<small>°${trend}</small></span>
          <span class="t">${ago(last.taken_at)}</span>` : '<span class="t">Pas de mesure</span>'}</span>
      </a>
      <div class="hm-body"><div class="hm-spark" data-spark="${m.id}"></div>
        <button class="btn small" data-act="temp" data-m="${m.id}" title="Température">🌡️</button>
        <button class="btn small" data-act="intake" data-m="${m.id}" title="Médicament">💊</button></div>
      ${pills ? `<div class="hm-meds">${pills}</div>` : ''}
    </article>`;
  }
  function drawSpark(box) {
    const m = member(box.dataset.spark);
    const to = Date.now(); const from = to - 48 * H;
    const ts = memberTemps(m.id).filter((t) => new Date(t.taken_at) >= from - 6 * H);
    if (!ts.length) { box.innerHTML = ''; return; }
    box.innerHTML = chartSVG({ temps: ts, intakes: [], from, to, width: Math.max(120, box.clientWidth), height: 40, spark: true, color: m.color }).svg;
  }

  // ---------- fiche membre
  function viewMember(m) {
    const ts = memberTemps(m.id); const last = ts.at(-1);
    const from = Date.now() - RANGES[S.range];
    const inRange = ts.filter((t) => new Date(t.taken_at) >= from);
    const maxT = inRange.length ? Math.max(...inRange.map((t) => t.value)) : null;
    const intk = memberIntakes(m.id).filter((t) => new Date(t.taken_at) >= from);
    const ms = medStatus(m.id, 48);
    const ids = [...new Set(intk.map((i) => i.medication_id))];
    let h = `<div class="grid grid-2"><div class="stack" style="gap:12px">
      <div class="seg">${Object.keys(RANGES).map((k) => `<button data-act="range" data-r="${k}" class="${S.range === k ? 'on' : ''}">${k}</button>`).join('')}</div>
      <div class="card" style="padding:10px 6px 4px"><div data-chart="${m.id}"></div>
        ${ids.length ? `<div class="legend">${ids.map((id) => { const x = med(id); return x ? `<span><i style="background:${x.color}"></i>${esc(x.name)}</span>` : ''; }).join('')}</div>` : ''}</div>
      <div class="stats">
        <div class="card stat"><div class="k">Dernière</div><div class="v" style="color:${tempInfo(last?.value).c}">${last ? `${fmtNum(last.value.toFixed(1))}°` : '–'}</div></div>
        <div class="card stat"><div class="k">Max ${S.range}</div><div class="v" style="color:${tempInfo(maxT).c}">${maxT != null ? `${fmtNum(maxT.toFixed(1))}°` : '–'}</div></div>
        <div class="card stat"><div class="k">Prises ${S.range}</div><div class="v">${intk.length}</div></div>
      </div>
      ${m.growth_tracking ? growthCard(m) : `<div class="card"><div class="row"><span style="font-size:1.5rem">⚖️</span><div style="flex:1">
        <b>${m.weight_kg ? `${fmtNum(m.weight_kg)} kg` : 'Poids non renseigné'}</b>${m.birthdate ? ` · ${age(m.birthdate)}` : ''}
        <div class="small muted">Sert à pré-remplir les pipettes dose-poids. Pense à le mettre à jour.</div></div>
        <button class="btn small" data-act="weight" data-m="${m.id}">Modifier</button></div></div>`}
    </div><div class="stack" style="gap:12px">`;
    if (ms.length) {
      h += `<section class="card"><h2 style="margin-bottom:8px">💊 Médicaments récents</h2>${ms.map((s) => `
        <div class="list-row clickable" data-act="intake" data-m="${m.id}" data-med="${s.med.id}">
          <span class="h-ic" style="background:color-mix(in srgb, ${s.med.color} 20%, transparent)">💊</span>
          <div style="flex:1;min-width:0"><b>${esc(s.med.name)}</b><div class="small muted">Dernière ${fmtDT(s.last)} (${ago(s.last)}) · ${s.count24} prise${s.count24 > 1 ? 's' : ''} / 24 h</div></div>
          <div style="text-align:right;font-weight:800;font-size:.85rem;color:${s.ready ? 'var(--ok)' : 'var(--warn)'}">
            ${s.next ? (s.ready ? 'Possible' : `Dès ${fmtTime(s.next)}<div class="small muted">dans ${dur(s.next - Date.now())}</div>`) : ''}</div>
        </div>`).join('')}</section>`;
    }
    h += `<section class="card"><div class="row" style="margin-bottom:6px"><h2>🗒️ Historique (${S.range})</h2><span class="spacer"></span>
      <a class="btn small" href="/api/health/export.csv?member=${m.id}" download>⬇️ CSV</a></div>${timelineHTML(m.id, from)}</section></div></div>`;
    return h;
  }
  function drawChart(box) {
    const m = member(box.dataset.chart);
    const to = Date.now(); const from = to - RANGES[S.range];
    const c = chartSVG({ temps: memberTemps(m.id), intakes: memberIntakes(m.id).filter((i) => new Date(i.taken_at) >= from),
      from, to, width: Math.max(300, box.clientWidth), height: 240, color: m.color });
    box.innerHTML = c.svg;
    attachChartTip(box, c);
  }

  // ---------- journal
  function timelineHTML(memberId, from) {
    const keep = (x) => (memberId === 'all' || String(x.member_id) === String(memberId)) && (!from || new Date(x.taken_at) >= from);
    const list = [
      ...S.data.temperatures.filter(keep).map((x) => ({ ...x, _k: 'temperatures' })),
      ...S.data.intakes.filter(keep).map((x) => ({ ...x, _k: 'intakes' })),
    ].sort((a, b) => b.taken_at.localeCompare(a.taken_at));
    if (!list.length) return '<div class="empty small">Rien sur cette période</div>';
    let h = ''; let day = '';
    for (const e of list) {
      const d = fmtDayH(e.taken_at);
      if (d !== day) { h += `<div class="day-h">${d}</div>`; day = d; }
      const mm = member(e.member_id);
      const who = memberId === 'all' && mm ? `${esc(mm.avatar)} ${esc(mm.name)} · ` : '';
      const by = e.created_by ? `par ${firstName(e.created_by)}` : '';
      if (e._k === 'temperatures') {
        const ti = tempInfo(e.value);
        h += `<div class="list-row clickable ${e._pending ? 'pending' : ''}" data-act="edit-temp" data-id="${e.id}">
          <span class="h-ic" style="background:color-mix(in srgb, ${ti.c} 16%, transparent)">🌡️</span>
          <div style="flex:1;min-width:0"><b style="color:${ti.c}">${fmtNum(e.value.toFixed(1))} °C</b> <span class="t-badge" style="background:${ti.c}">${ti.l}</span>
            <div class="small muted ellipsis">${who}${[e.method, e.note, by].filter(Boolean).map(esc).join(' · ')}</div></div>
          <span class="h-time">${fmtTime(e.taken_at)}</span></div>`;
      } else {
        const md = med(e.medication_id) || { name: '?', color: '#999' };
        h += `<div class="list-row clickable ${e._pending ? 'pending' : ''}" data-act="edit-intake" data-id="${e.id}">
          <span class="h-ic" style="background:color-mix(in srgb, ${md.color} 20%, transparent)">💊</span>
          <div style="flex:1;min-width:0"><b>${esc(md.name)}</b>${e.dose != null ? ` <span class="muted">${fmtNum(e.dose)} ${esc(e.unit || '')}</span>` : ''}
            <div class="small muted ellipsis">${who}${[e.note, by].filter(Boolean).map(esc).join(' · ')}</div></div>
          <span class="h-time">${fmtTime(e.taken_at)}</span></div>`;
      }
    }
    return h;
  }
  function viewJournal() {
    return `<div class="chips chips-scroll" style="margin-bottom:12px">
      <button class="chip ${S.journalMember === 'all' ? 'on' : ''}" data-act="jm" data-m="all">Tout le monde</button>
      ${S.data.members.map((m) => `<button class="chip ${String(S.journalMember) === String(m.id) ? 'on' : ''}" style="--c:${m.color}" data-act="jm" data-m="${m.id}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`).join('')}</div>
      <section class="card">${timelineHTML(S.journalMember, null)}</section>
      <p class="small muted" style="text-align:center">${S.data.days} derniers jours · export complet dans « Médicaments & réglages »</p>`;
  }

  // ---------- médicaments & réglages
  function viewMeds() {
    const st = S.data.settings;
    return `<div class="grid grid-2">
      <section class="card"><div class="row" style="margin-bottom:6px"><h2>💊 Médicaments</h2><span class="spacer"></span><button class="btn small" data-act="med-new">＋ Ajouter</button></div>
        ${activeMeds().map((m) => `<div class="list-row clickable" data-act="med-edit" data-id="${m.id}">
          <span class="dot" style="--c:${m.color};margin:0"></span>
          <div style="flex:1;min-width:0"><b>${esc(m.name)}</b><div class="small muted">${[m.detail, m.min_interval_h ? `intervalle ${fmtNum(m.min_interval_h)} h` : ''].filter(Boolean).map(esc).join(' · ')}</div></div>
          <span class="muted">›</span></div>`).join('')}
        <p class="small muted">Les intervalles minimum servent au rappel « prochaine prise possible ». Ils sont indicatifs : vérifie la notice ou l'ordonnance.</p></section>
      <div class="stack" style="gap:16px">
        <section class="card stack"><h2>🔔 Rappels</h2>
          <label class="field">Rappel pour reprendre la température (si ≥ 38 °C)
            <select data-set="temp_reminder_h">${[0, 2, 3, 4, 6, 8].map((n) => `<option value="${n}" ${Number(st.temp_reminder_h) === n ? 'selected' : ''}>${n ? `${n} h après la dernière mesure` : 'Désactivé'}</option>`).join('')}</select></label>
          <div class="small muted">Qui reçoit quoi (prise possible, médicament donné par l'autre parent, température, heures calmes) :</div>
          <a class="btn small" href="#/notifications" style="align-self:flex-start">🔔 Réglages des notifications ›</a></section>
        <section class="card stack"><h2>📏 Suivi de croissance</h2>
          <div class="small muted">Poids, taille et IMC avec courbes. Choisis les profils suivis :</div>
          <div class="chips">${S.data.members.map((m) => `<button class="chip ${m.growth_tracking ? 'on' : ''}" style="--c:${m.color}" data-act="gt" data-m="${m.id}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`).join('')}</div></section>
        <section class="card stack"><h2>📺 Écran de la maison</h2>
          <label class="check"><input type="checkbox" data-set="show_on_display" ${st.show_on_display ? 'checked' : ''}> Afficher un bandeau discret quand quelqu'un est malade</label>
          <div class="small muted">Ex. « 🧒 Sélène 38,6° · Paracétamol dès 20:15 ». Disparaît 24 h après la dernière saisie.</div></section>
        <section class="card stack"><h2>💾 Données</h2>
          <div class="row"><a class="btn" href="/api/health/export.csv" download>⬇️ CSV (médecin, tableur)</a><a class="btn" href="/api/health/export.json" download>⬇️ Sauvegarde JSON</a></div></section>
      </div></div>`;
  }

  // ---------- événements
  const onClick = async (e) => {
    const b = e.target.closest('[data-act]'); if (!b || !view.contains(b)) return;
    if (await handleAction(b)) return;
    const a = b.dataset.act;
    if (a === 'temp') sheetTemp({ memberId: b.dataset.m || undefined });
    else if (a === 'intake') sheetIntake({ memberId: b.dataset.m || undefined, medId: b.dataset.med });
    else if (a === 'edit-temp' || a === 'edit-intake') {
      const en = byId(S.data[a === 'edit-temp' ? 'temperatures' : 'intakes'], b.dataset.id);
      if (en?._pending) return toast('En attente de synchronisation');
      if (en) (a === 'edit-temp' ? sheetTemp : sheetIntake)({ entry: en });
    } else if (a === 'range') {
      S.range = b.dataset.r; localStorage.setItem('sante_range', S.range); draw();
      if (S.range === '30j' && S.data.days < 60) loadState().catch(() => {});
    } else if (a === 'jm') { S.journalMember = b.dataset.m; draw(); }
    else if (a === 'weight') sheetWeight(member(b.dataset.m));
    else if (a === 'growth-add') sheetGrowth({ memberId: b.dataset.m });
    else if (a === 'growth-edit') { const g = byId(S.data.growth, b.dataset.id); if (g) sheetGrowth({ entry: g }); }
    else if (a === 'gmode') { S.gmode = b.dataset.g; localStorage.setItem('sante_gmode', S.gmode); draw(); }
    else if (a === 'gt') {
      const m = member(b.dataset.m);
      try {
        const r = await fetch(`/api/members/${m.id}`, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ growth_tracking: !m.growth_tracking }) });
        const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Erreur');
        m.growth_tracking = j.growth_tracking; saveCache(); draw(); loadMembers().catch(() => {});
        toast(m.growth_tracking ? `Suivi de croissance activé pour ${m.name}` : `Suivi masqué pour ${m.name}`);
      } catch (err) { toast(err.message, true); }
    }
    else if (a === 'med-new') sheetMed();
    else if (a === 'med-edit') sheetMed({ m: med(b.dataset.id) });
  };
  const onSetting = async (e) => {
    if (await handleChange(e.target)) return;
    const k = e.target.dataset.set; if (!k) return;
    const v = e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value);
    try { S.data.settings = await call('PUT', '/settings', { [k]: v }); saveCache(); toast('Enregistré ✓'); } catch (err) { toast(err.message, true); }
  };
  view.addEventListener('click', onClick);
  view.addEventListener('change', onSetting);

  // temps réel : l'autre parent voit les saisies immédiatement
  let reloadT;
  const es = new EventSource('/api/health/events');
  es.addEventListener('change', (ev) => {
    const d = JSON.parse(ev.data);
    if (d.kind === 'care') { clearTimeout(refreshCare.t); refreshCare.t = setTimeout(refreshCare, 250); }
    else if (['meals', 'shopping', 'pantry'].includes(d.kind)) return;
    else { clearTimeout(reloadT); reloadT = setTimeout(() => loadState().catch(() => {}), 250); }
    if (d.kind === 'members') loadMembers().catch(() => {});
    if (d.by && d.by !== state.me?.email) {
      const what = { temperatures: 'une température', intakes: 'une prise de médicament', members: 'la famille', medications: 'les médicaments', settings: 'les réglages', growth: 'une mesure de croissance', care: 'le suivi santé' }[d.kind] || 'les données';
      toast(`${firstName(d.by)} a mis à jour ${what}`);
    }
  });
  const onOnline = () => { flushQueue(); draw(); };
  const onVisible = () => { if (!document.hidden) { loadState().catch(() => {}); flushQueue(); refreshCare(); } };
  let rT; const onResize = () => { clearTimeout(rT); rT = setTimeout(() => rerender(), 150); };
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', draw);
  window.addEventListener('resize', onResize);
  document.addEventListener('visibilitychange', onVisible);
  const timer = setInterval(rerender, 60e3); // « il y a … » et comptes à rebours

  return () => {
    es.close(); clearInterval(timer); clearTimeout(reloadT);
    view.removeEventListener('click', onClick);
    view.removeEventListener('change', onSetting);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', draw);
    window.removeEventListener('resize', onResize);
    document.removeEventListener('visibilitychange', onVisible);
    rerender = () => {};
  };
}

// ------------------------------------------------------------------ formulaires
function memberChoice(sel) {
  let current = String(sel);
  const node = el('<div class="chips"></div>');
  const listeners = [];
  for (const m of S.data.members) {
    const c = el(`<button type="button" class="chip ${String(m.id) === current ? 'on' : ''}" style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`);
    c.onclick = () => { current = String(m.id); node.querySelectorAll('.chip').forEach((x) => x.classList.toggle('on', x === c)); listeners.forEach((f) => f(current)); };
    node.appendChild(c);
  }
  return { node, value: () => Number(current), onChange: (f) => listeners.push(f) };
}
const defaultMember = (memberId) => memberId ?? (
  // par défaut : le dernier membre pour qui on a saisi quelque chose dans les 2 derniers jours, sinon le premier enfant
  [...S.data.temperatures, ...S.data.intakes].filter((x) => Date.now() - new Date(x.taken_at) < 48 * H)
    .sort((a, b) => b.taken_at.localeCompare(a.taken_at))[0]?.member_id
  ?? (S.data.members.find((m) => m.role === 'enfant') || S.data.members[0]).id);

async function sheetTemp({ memberId, entry } = {}) {
  const mc = memberChoice(entry?.member_id ?? defaultMember(memberId));
  const lastT = () => memberTemps(mc.value()).at(-1);
  let val = entry?.value ?? (lastT() && Date.now() - new Date(lastT().taken_at) < 24 * H ? lastT().value : 37.0);
  let method = entry?.method ?? localStorage.getItem(`sante_method_${mc.value()}`) ?? '';
  const body = el(`<div class="stack" style="gap:14px">
    <div class="tpick"><button type="button" class="step" data-d="-0.1" aria-label="moins">−</button><div class="val"></div><button type="button" class="step" data-d="0.1" aria-label="plus">+</button></div>
    <div class="tlabel"></div>
    <input type="range" class="trange" min="35" max="42" step="0.1">
    <label class="field">Méthode</label><div class="chips meth">${METHODS.map((x) => `<button type="button" class="chip" data-v="${x}">${x}</button>`).join('')}</div>
    <label class="field">Heure<input type="datetime-local" class="dt" value="${toLocalInput(entry?.taken_at || new Date())}"></label>
    <label class="field">Note<input type="text" class="note" maxlength="300" placeholder="Frissons, a bu, s'est endormi…" value="${esc(entry?.note || '')}"></label></div>`);
  body.prepend(mc.node);
  const upd = () => {
    val = Math.round(Math.min(44, Math.max(32, val)) * 10) / 10;
    const ti = tempInfo(val);
    body.querySelector('.val').innerHTML = `${fmtNum(val.toFixed(1))}<small>°C</small>`;
    body.querySelector('.val').style.color = ti.c;
    body.querySelector('.tlabel').textContent = ti.l; body.querySelector('.tlabel').style.color = ti.c;
    body.querySelector('.trange').value = val;
  };
  const drawMethod = () => body.querySelectorAll('.meth .chip').forEach((c) => c.classList.toggle('on', c.dataset.v === method));
  upd(); drawMethod();
  let rep;
  body.querySelectorAll('.step').forEach((b) => {
    const d = parseFloat(b.dataset.d);
    const go = () => { val += d; upd(); if (navigator.vibrate) navigator.vibrate(5); };
    const stop = () => clearTimeout(rep);
    b.addEventListener('pointerdown', () => { go(); rep = setTimeout(function r() { go(); rep = setTimeout(r, 70); }, 400); });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => b.addEventListener(ev, stop));
  });
  body.querySelector('.trange').addEventListener('input', (e) => { val = parseFloat(e.target.value); upd(); });
  body.querySelector('.meth').addEventListener('click', (e) => {
    const c = e.target.closest('.chip'); if (!c) return;
    method = method === c.dataset.v ? '' : c.dataset.v; drawMethod(); // 2e appui = désélection
  });
  mc.onChange((id) => { if (!entry) { method = localStorage.getItem(`sante_method_${id}`) ?? method; drawMethod(); } });

  const actions = [];
  if (entry && !entry._pending) actions.push({ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
    if (!(await confirmBox('Supprimer cette mesure ?'))) return false;
    await remove('temperatures', entry.id); toast('Mesure supprimée');
  } });
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const b = { member_id: mc.value(), value: val, method: method || null, taken_at: fromLocalInput(body.querySelector('.dt').value), note: body.querySelector('.note').value };
    if (b.method) localStorage.setItem(`sante_method_${b.member_id}`, b.method);
    if (entry) await update('temperatures', entry.id, b); else await create('temperatures', b);
    toast(`${fmtNum(val.toFixed(1))} °C enregistré`);
  } });
  await modal({ title: entry ? 'Modifier la mesure' : '🌡️ Nouvelle température', body, actions });
  rerender();
}

async function sheetIntake({ memberId, medId, entry } = {}) {
  const mc = memberChoice(entry?.member_id ?? defaultMember(memberId));
  let sel = String(entry?.medication_id ?? medId ?? '');
  const body = el(`<div class="stack" style="gap:14px">
    <label class="field">Médicament</label>
    <div class="chips meds">${activeMeds().map((m) => `<button type="button" class="chip" style="--c:${m.color}" data-v="${m.id}"><span class="dot" style="--c:${m.color};margin:0;width:10px;height:10px"></span>${esc(m.name)}</button>`).join('')}
      <button type="button" class="chip" data-new style="color:var(--accent)">＋ Autre</button></div>
    <div class="warn"></div>
    <div class="row"><label class="field" style="flex:2">Dose<input type="text" inputmode="decimal" class="dose" placeholder="ex. 500"></label>
      <label class="field" style="flex:1">Unité<input type="text" class="unit" maxlength="16" placeholder="mg, ml, kg…"></label></div>
    <div class="small muted hint" style="margin-top:-8px"></div>
    <label class="field">Heure<input type="datetime-local" class="dt" value="${toLocalInput(entry?.taken_at || new Date())}"></label>
    <label class="field">Note<input type="text" class="note" maxlength="300" placeholder="Vomi, à moitié pris…" value="${esc(entry?.note || '')}"></label></div>`);
  body.prepend(mc.node);
  const q = (s) => body.querySelector(s);
  const drawMeds = () => body.querySelectorAll('.meds .chip[data-v]').forEach((c) => c.classList.toggle('on', c.dataset.v === sel));

  const refresh = (prefill) => {
    const m = med(sel); const mem = member(mc.value());
    const warn = q('.warn');
    if (!m || !mem) { warn.innerHTML = ''; return; }
    if (prefill && !entry) {
      // dose par défaut : dernière dose donnée à ce membre pour ce médicament, sinon poids pour les pipettes dose-poids
      const lastSame = memberIntakes(mem.id).filter((i) => String(i.medication_id) === String(m.id)).at(-1);
      let dose = lastSame?.dose ?? m.default_dose ?? '';
      let hint = lastSame?.dose != null ? 'Dernière dose donnée' : '';
      if (m.unit === 'kg' && mem.weight_kg && (dose === '' || lastSame)) {
        dose = mem.weight_kg; hint = `Poids de ${mem.name} (pipette graduée en kg)`;
      }
      q('.dose').value = dose === '' ? '' : fmtNum(dose);
      q('.unit').value = lastSame?.unit || m.unit || '';
      q('.hint').textContent = hint;
    }
    // alerte si l'intervalle minimum n'est pas respecté
    const ref = new Date(q('.dt').value).getTime() || Date.now();
    const same = memberIntakes(mem.id).filter((i) => String(i.medication_id) === String(m.id) && (!entry || i.id !== entry.id) && new Date(i.taken_at).getTime() <= ref);
    const prev = same.at(-1);
    const n24 = same.filter((i) => ref - new Date(i.taken_at) < 24 * H).length;
    if (prev && m.min_interval_h) {
      const since = ref - new Date(prev.taken_at).getTime();
      if (since < m.min_interval_h * H) {
        warn.innerHTML = `<div class="warn-box">⚠️ Dernière prise de ${esc(m.name)} il y a ${dur(since)} (${fmtTime(prev.taken_at)}). Intervalle indiqué : ${fmtNum(m.min_interval_h)} h → possible à partir de ${fmtTime(new Date(prev.taken_at).getTime() + m.min_interval_h * H)}.${n24 ? `<br>${n24} prise${n24 > 1 ? 's' : ''} sur les dernières 24 h.` : ''}</div>`;
        return;
      }
    }
    warn.innerHTML = prev ? `<div class="ok-box">Dernière prise : ${fmtDT(prev.taken_at)} (${ago(prev.taken_at)}) · ${n24} sur 24 h</div>` : '';
  };
  if (entry) { q('.dose').value = entry.dose == null ? '' : fmtNum(entry.dose); q('.unit').value = entry.unit || ''; }
  drawMeds();
  refresh(!entry);
  mc.onChange(() => refresh(true));
  q('.dt').addEventListener('change', () => refresh(false));
  let wantNew = false;
  body.querySelector('.meds').addEventListener('click', (e) => {
    const c = e.target.closest('.chip'); if (!c) return;
    if (c.hasAttribute('data-new')) { wantNew = true; body.closest('.modal-back')?.querySelector('[data-close]')?.click(); return; }
    sel = c.dataset.v; drawMeds(); refresh(true);
  });

  const actions = [];
  if (entry && !entry._pending) actions.push({ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
    if (!(await confirmBox('Supprimer cette prise ?'))) return false;
    await remove('intakes', entry.id); toast('Prise supprimée');
  } });
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    if (!sel) throw new Error('Choisis un médicament');
    const dose = parseNum(q('.dose').value);
    if (dose != null && Number.isNaN(dose)) throw new Error('Dose invalide');
    const b = { member_id: mc.value(), medication_id: Number(sel), dose, unit: q('.unit').value.trim() || null,
      taken_at: fromLocalInput(q('.dt').value), note: q('.note').value };
    if (entry) await update('intakes', entry.id, b); else await create('intakes', b);
    toast(`${med(sel).name} enregistré`);
  } });
  await modal({ title: entry ? 'Modifier la prise' : '💊 Prise de médicament', body, actions });
  if (wantNew) {
    const row = await sheetMed({});
    if (row) sheetIntake({ memberId: mc.value(), medId: row.id });
  }
  rerender();
}

async function sheetWeight(m) {
  const body = el(`<div class="row">
    <label class="field" style="flex:1">Poids (kg)<input type="text" inputmode="decimal" class="w" value="${fmtNum(m.weight_kg)}" placeholder="ex. 18,5"></label>
    <label class="field" style="flex:1">Date de naissance<input type="date" class="b" value="${esc(m.birthdate || '')}"></label></div>`);
  const ok = await modal({ title: `⚖️ ${m.name}`, body, actions: [{ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const r = await fetch(`/api/members/${m.id}`, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weight_kg: body.querySelector('.w').value, birthdate: body.querySelector('.b').value || null }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error || 'Erreur');
    Object.assign(m, j);
  } }] });
  if (ok) { toast('Enregistré ✓'); await loadMembers(); rerender(); }
}

async function sheetGrowth({ memberId, entry } = {}) {
  const m = member(entry?.member_id ?? memberId);
  const lw = lastOf(m.id, 'weight_kg'); const lh = lastOf(m.id, 'height_cm');
  const today = new Date().toLocaleDateString('sv-SE');
  const body = el(`<div class="stack" style="gap:14px">
    <div class="row">
      <label class="field" style="flex:1">⚖️ Poids (kg)<input type="text" inputmode="decimal" class="w" placeholder="${lw ? fmtV(lw.weight_kg) : 'ex. 21,4'}" value="${entry?.weight_kg != null ? fmtNum(entry.weight_kg) : ''}"></label>
      <label class="field" style="flex:1">📏 Taille (cm)<input type="text" inputmode="decimal" class="h" placeholder="${lh ? fmtV(lh.height_cm) : 'ex. 118'}" value="${entry?.height_cm != null ? fmtNum(entry.height_cm) : ''}"></label></div>
    <div class="imc-live small muted"></div>
    <label class="field">Date<input type="date" class="d" max="${today}" value="${esc(entry?.measured_on || today)}"></label>
    <label class="field">Note<input type="text" class="n" maxlength="300" placeholder="Visite médicale, carnet de santé…" value="${esc(entry?.note || '')}"></label>
    ${!m.birthdate ? '<div class="small muted">Astuce : renseigne la date de naissance (Réglages) pour voir l\'âge à chaque mesure.</div>' : ''}</div>`);
  const q = (s) => body.querySelector(s);
  const live = () => {
    const w = parseNum(q('.w').value); const h = parseNum(q('.h').value) ?? (lh ? lh.height_cm : null);
    const v = bmi(w, h);
    q('.imc-live').textContent = v && v > 5 && v < 80 ? `IMC : ${fmtV(v)}${parseNum(q('.h').value) == null ? ` (avec la dernière taille ${fmtV(lh.height_cm)} cm)` : ''}${isAdult(m) ? ` · ${bmiLabel(v)}` : ''}` : '';
  };
  q('.w').addEventListener('input', live); q('.h').addEventListener('input', live); live();
  const actions = [];
  if (entry) actions.push({ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
    if (!(await confirmBox('Supprimer cette mesure ?'))) return false;
    await remove('growth', entry.id); toast('Mesure supprimée');
  } });
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const w = parseNum(q('.w').value); const h = parseNum(q('.h').value);
    if ((w != null && Number.isNaN(w)) || (h != null && Number.isNaN(h))) throw new Error('Valeur invalide');
    const b = { member_id: m.id, weight_kg: w, height_cm: h, measured_on: q('.d').value || today, note: q('.n').value };
    if (entry) await update('growth', entry.id, b); else await create('growth', b);
    loadState().catch(() => {}); loadMembers().catch(() => {}); // le poids du membre suit la dernière mesure
    toast('Mesure enregistrée ✓');
  } });
  await modal({ title: `📏 ${m.avatar} ${m.name}${entry ? ' — modifier' : ''}`, body, actions });
  rerender();
}

async function sheetMed({ m } = {}) {
  const cur = m || { name: '', detail: '', unit: '', default_dose: null, min_interval_h: null, color: COLORS[S.data.medications.length % COLORS.length] };
  let color = cur.color;
  const body = el(`<div class="stack" style="gap:14px">
    <label class="field">Nom<input type="text" class="n" maxlength="80" value="${esc(cur.name)}" placeholder="ex. Amoxicilline"></label>
    <label class="field">Détail<input type="text" class="d" maxlength="160" value="${esc(cur.detail || '')}" placeholder="Marque, forme…"></label>
    <div class="row"><label class="field" style="flex:1">Dose habituelle<input type="text" inputmode="decimal" class="q" value="${fmtNum(cur.default_dose)}"></label>
      <label class="field" style="flex:1">Unité<input type="text" class="u" maxlength="16" value="${esc(cur.unit || '')}" placeholder="mg, ml, kg…"></label></div>
    <label class="field">Intervalle minimum entre 2 prises (heures)<input type="text" inputmode="decimal" class="i" value="${fmtNum(cur.min_interval_h)}" placeholder="vide = pas de rappel"></label>
    <div class="small muted" style="margin-top:-8px">Selon la notice ou l'ordonnance. Une unité « kg » pré-remplit le poids de l'enfant (pipette dose-poids).</div>
    <label class="field">Couleur</label><div class="swatches">${COLORS.map((c) => `<button type="button" class="sw" style="background:${c}" data-c="${c}"></button>`).join('')}</div></div>`);
  const drawSw = () => body.querySelectorAll('.sw').forEach((b) => b.classList.toggle('on', b.dataset.c === color));
  drawSw();
  body.querySelector('.swatches').addEventListener('click', (e) => { const b = e.target.closest('.sw'); if (b) { color = b.dataset.c; drawSw(); } });
  const v = (s) => body.querySelector(s).value;
  let created = null;
  const actions = [];
  if (m) actions.push({ label: '🗑️ Retirer', cls: 'danger left', onClick: async () => {
    if (!(await confirmBox(`Retirer ${m.name} de la liste ? (l'historique des prises est conservé)`, 'Retirer'))) return false;
    await remove('medications', m.id);
  } });
  actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const b = { name: v('.n'), detail: v('.d'), unit: v('.u'), default_dose: v('.q'), min_interval_h: v('.i'), color };
    if (m) await update('medications', m.id, b); else created = await create('medications', b);
  } });
  await modal({ title: m ? 'Modifier le médicament' : 'Nouveau médicament', body, actions });
  rerender();
  return created;
}
