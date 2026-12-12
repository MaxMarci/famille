// Utilitaires partagés de l'interface d'administration

export const state = { me: null, members: [], memberMap: new Map() };

export async function api(method, url, body) {
  const res = await fetch(`/api${url}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401) { location.href = '/login'; throw new Error('Session expirée'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erreur ${res.status}`);
  return data;
}

export async function loadMembers() {
  state.members = await api('GET', '/members');
  state.memberMap = new Map(state.members.map((m) => [m.id, m]));
  return state.members;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function el(html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

export function toast(msg, isError = false) {
  const t = el(`<div class="toast ${isError ? 'error' : ''}">${esc(msg)}</div>`);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), isError ? 4500 : 2500);
}

export async function guard(fn) {
  try { return await fn(); } catch (e) { toast(e.message, true); throw e; }
}

// ---------- dates ----------
const pad = (n) => String(n).padStart(2, '0');
export const todayKey = () => dateKey(new Date());
export const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const fromKey = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
export const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return dateKey(d); };
export const mondayOf = (k) => { const d = fromKey(k); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dateKey(d); };
export const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const fmtDay = (k, opts = { weekday: 'long', day: 'numeric', month: 'long' }) => fromKey(k).toLocaleDateString('fr-FR', opts);
export const DAYS_SHORT = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
export const DAYS_LONG = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

// ---------- membres ----------
export function avatars(ids = []) {
  const list = ids.map((id) => state.memberMap.get(id)).filter(Boolean);
  if (!list.length) return '';
  return `<span class="avatars">${list.map((m) => `<span style="--c:${m.color}" title="${esc(m.name)}">${esc(m.avatar)}</span>`).join('')}</span>`;
}
export function itemColor(it) {
  if (it.color) return it.color;
  const ids = it.member_ids || [];
  if (ids.length === 1 && state.memberMap.get(ids[0])) return state.memberMap.get(ids[0]).color;
  return 'var(--accent)';
}

/** Sélecteur de membres (chips). Retourne { node, value() } */
export function memberPicker(selected = []) {
  const sel = new Set(selected);
  const node = el('<div class="chips"></div>');
  for (const m of state.members) {
    const c = el(`<button type="button" class="chip ${sel.has(m.id) ? 'on' : ''}" style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`);
    c.onclick = () => { sel.has(m.id) ? sel.delete(m.id) : sel.add(m.id); c.classList.toggle('on'); };
    node.appendChild(c);
  }
  const all = el('<button type="button" class="chip">👪 Tous</button>');
  all.onclick = () => {
    const allOn = sel.size === state.members.length;
    sel.clear();
    if (!allOn) state.members.forEach((m) => sel.add(m.id));
    node.querySelectorAll('.chip[style]').forEach((c, i) => c.classList.toggle('on', !allOn));
  };
  node.appendChild(all);
  return { node, value: () => state.members.filter((m) => sel.has(m.id)).map((m) => m.id) };
}

/** Filtre membres (un seul ou tous) — onChange(memberId|null) */
export function memberFilter(current, onChange) {
  const node = el('<div class="chips"></div>');
  const render = () => {
    node.innerHTML = '';
    const all = el(`<button class="chip ${current == null ? 'on' : ''}">Tout le monde</button>`);
    all.onclick = () => { current = null; render(); onChange(null); };
    node.appendChild(all);
    for (const m of state.members) {
      const c = el(`<button class="chip ${current === m.id ? 'on' : ''}" style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`);
      c.onclick = () => { current = m.id; render(); onChange(m.id); };
      node.appendChild(c);
    }
  };
  render();
  return node;
}

// ---------- emojis ----------
export const EMOJIS = [
  '⭐', '🥣', '🍳', '🍽️', '🥪', '🍎', '🪥', '🛁', '🚿', '👕', '🎒', '🏫', '📚', '✏️', '📖', '🎹', '🎸', '🎨',
  '🥋', '⚽', '🏊', '🤸', '🩰', '🚲', '🌳', '🐶', '🐱', '🧸', '🎮', '📺', '🌙', '😴', '🛏️', '🧺', '👚', '🧹',
  '🧽', '🗑️', '♻️', '🛒', '🚗', '🚌', '🏥', '🦷', '💊', '💇', '🎂', '🎁', '🎉', '📞', '💻', '💼', '🏃', '🧘',
  '🌱', '💧', '🔔', '📌', '❤️', '🏡', '☀️', '🌧️', '❄️', '🍝', '🥕', '🧁', '🧃', '💌', '✈️', '🎄',
];

export function emojiField(value = '⭐') {
  let current = value;
  const node = el(`<div class="stack">
    <div class="emoji-field"><button type="button" class="emoji-btn">${esc(current)}</button>
    <span class="muted small">Touchez pour choisir une illustration</span></div></div>`);
  const btn = node.querySelector('.emoji-btn');
  let grid = null;
  btn.onclick = () => {
    if (grid) { grid.remove(); grid = null; return; }
    grid = el('<div class="emoji-grid"></div>');
    for (const e of EMOJIS) {
      const b = el(`<button type="button">${e}</button>`);
      b.onclick = () => { current = e; btn.textContent = e; grid.remove(); grid = null; };
      grid.appendChild(b);
    }
    const custom = el('<input type="text" placeholder="…ou collez un emoji" style="grid-column:1/-1" maxlength="8">');
    custom.oninput = () => { if (custom.value.trim()) { current = custom.value.trim(); btn.textContent = current; } };
    grid.appendChild(custom);
    node.appendChild(grid);
  };
  return { node, value: () => current };
}

// ---------- modal ----------
export function modal({ title, body, actions = [] }) {
  return new Promise((resolve) => {
    const back = el(`<div class="modal-back"><div class="modal" role="dialog" aria-modal="true">
      <header><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Fermer">✕</button></header>
      <div class="body"></div><footer></footer></div></div>`);
    const close = (v) => { back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    back.querySelector('[data-close]').onclick = () => close(null);
    back.addEventListener('mousedown', (e) => { if (e.target === back) close(null); });
    const b = back.querySelector('.body');
    if (typeof body === 'string') b.innerHTML = body; else b.appendChild(body);
    const f = back.querySelector('footer');
    for (const a of actions) {
      const btn = el(`<button class="btn ${a.cls || ''}">${esc(a.label)}</button>`);
      btn.onclick = async () => {
        if (!a.onClick) return close(a.value ?? null);
        btn.disabled = true;
        try {
          const v = await a.onClick();
          if (v !== false) close(v ?? true);
        } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
      };
      f.appendChild(btn);
    }
    document.body.appendChild(back);
    const first = back.querySelector('input[type=text]');
    if (first && window.matchMedia('(pointer:fine)').matches) first.focus();
  });
}

export async function confirmBox(text, okLabel = 'Supprimer') {
  return !!(await modal({ title: 'Confirmer', body: `<p>${esc(text)}</p>`, actions: [
    { label: 'Annuler', value: false }, { label: okLabel, cls: 'primary', value: true }] }));
}
