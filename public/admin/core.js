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
  const t = el(`<div class="toast ${isError ? 'error' : ''}" role="${isError ? 'alert' : 'status'}">${esc(msg)}</div>`);
  document.querySelectorAll('.toast:not(.undo)').forEach((x) => x.remove());
  if (document.querySelector('.toast.undo')) t.classList.add('above'); // ne masque pas « Annuler »
  document.body.appendChild(t);
  setTimeout(() => t.remove(), isError ? 4500 : 2500);
}

/** Message avec bouton « Annuler » (6 s) */
export function undoToast(msg, undo) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = el(`<div class="toast undo" role="status"><span>${esc(msg)}</span> <button>Annuler</button></div>`);
  t.querySelector('button').onclick = () => { t.remove(); undo(); };
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 6000);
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
  if (list.length > 2 && list.length === state.members.length) return '<span class="avatars"><span class="all" title="Toute la famille">👪</span></span>';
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
    const c = el(`<button type="button" class="chip ${sel.has(m.id) ? 'on' : ''}" aria-pressed="${sel.has(m.id)}" style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`);
    c.onclick = () => { sel.has(m.id) ? sel.delete(m.id) : sel.add(m.id); c.setAttribute('aria-pressed', c.classList.toggle('on')); };
    node.appendChild(c);
  }
  const all = el('<button type="button" class="chip">👪 Tous</button>');
  all.onclick = () => {
    const allOn = sel.size === state.members.length;
    sel.clear();
    if (!allOn) state.members.forEach((m) => sel.add(m.id));
    node.querySelectorAll('.chip[style]').forEach((c) => { c.classList.toggle('on', !allOn); c.setAttribute('aria-pressed', !allOn); });
  };
  node.appendChild(all);
  return { node, value: () => state.members.filter((m) => sel.has(m.id)).map((m) => m.id) };
}

/** Filtre membres (un seul ou tous) — onChange(memberId|null) */
export function memberFilter(current, onChange) {
  const node = el('<div class="chips chips-scroll"></div>');
  const render = () => {
    const x = node.scrollLeft;
    node.innerHTML = '';
    const all = el(`<button class="chip ${current == null ? 'on' : ''}" aria-pressed="${current == null}">Tout le monde</button>`);
    all.onclick = () => { current = null; render(); onChange(null); };
    node.appendChild(all);
    for (const m of state.members) {
      const c = el(`<button class="chip ${current === m.id ? 'on' : ''}" aria-pressed="${current === m.id}" style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`);
      c.onclick = () => { current = m.id; render(); onChange(m.id); };
      node.appendChild(c);
    }
    node.scrollLeft = x;
  };
  render();
  return node;
}

/** Rangées de pastilles qui défilent (téléphone) : garde la pastille active visible */
export function showActiveChip(root) {
  root.querySelectorAll('.chips-scroll').forEach((row) => {
    const on = row.querySelector('.on');
    if (on) row.scrollLeft = on.offsetLeft - row.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
  });
}

// ---------- emojis ----------
export const EMOJIS = [
  '⭐', '🥣', '🍳', '🍽️', '🥪', '🍎', '🪥', '🛁', '🚿', '👕', '🎒', '🏫', '📚', '✏️', '📖', '🎹', '🎸', '🎨',
  '🥋', '⚽', '🏊', '🤸', '🩰', '🚲', '🌳', '🐶', '🐱', '🧸', '🎮', '📺', '🌙', '😴', '🛏️', '🧺', '👚', '🧹',
  '🧽', '🗑️', '♻️', '🛒', '🚗', '🚌', '🏥', '🦷', '💊', '💇', '🎂', '🎁', '🎉', '📞', '💻', '💼', '🏃', '🧘',
  '🌱', '💧', '🔔', '📌', '❤️', '🏡', '☀️', '🌧️', '❄️', '🍝', '🥕', '🧁', '🧃', '💌', '✈️', '🎄',
];

/** Choix d'une illustration. `beside` : champ affiché à droite du bouton (l'intitulé, en général). */
export function emojiField(value = '⭐', beside = null) {
  let current = value;
  const node = el(`<div class="stack">
    <div class="emoji-field"><button type="button" class="emoji-btn">${esc(current)}</button>
    <span class="muted small">Touchez pour choisir une illustration</span></div></div>`);
  const btn = node.querySelector('.emoji-btn');
  btn.setAttribute('aria-label', 'Choisir une illustration');
  if (beside) { beside.style.flex = '1'; node.querySelector('.emoji-field').classList.add('with-title'); btn.nextElementSibling.replaceWith(beside); }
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
/* Le bouton « retour » du téléphone ferme la fiche ouverte au lieu de quitter la page :
   une entrée d'historique est ajoutée tant qu'au moins une fiche est ouverte. */
const openModals = [];
let backGuard = false; // entrée d'historique présente
let guardHash = '';
let leaving = false; // history.back() demandé par nous
function addBackGuard() {
  if (backGuard) return;
  backGuard = true; guardHash = location.hash;
  history.pushState({ modal: true }, '');
}
function dropBackGuard() {
  // différé : une autre fiche peut s'ouvrir, ou une navigation suivre, juste après la fermeture
  setTimeout(() => {
    if (openModals.length || !backGuard) return;
    backGuard = false;
    if (history.state?.modal) { leaving = true; history.back(); }
  }, 0);
}
window.addEventListener('popstate', () => {
  if (leaving) {
    leaving = false;
    if (openModals.length && !history.state?.modal) { backGuard = false; addBackGuard(); }
    return;
  }
  if (!backGuard || history.state?.modal) return;
  backGuard = false;
  if (location.hash !== guardHash) { [...openModals].forEach((m) => m.close(null)); return; } // changement de page
  openModals[openModals.length - 1]?.requestClose();
  if (openModals.length) addBackGuard();
});
if (history.state?.modal) history.replaceState(null, ''); // page rechargée avec une fiche ouverte

/** Fiche modale. `isDirty()` : si vrai, on demande confirmation avant de perdre la saisie. */
export function modal({ title, body, actions = [], isDirty = null }) {
  return new Promise((resolve) => {
    const back = el(`<div class="modal-back"><div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      <header><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Fermer">✕</button></header>
      <div class="body"></div><footer></footer></div></div>`);
    const opener = document.activeElement;
    let asking = false;
    const me = {
      close(v) {
        const i = openModals.indexOf(me);
        if (i < 0) return;
        openModals.splice(i, 1);
        back.remove();
        document.removeEventListener('keydown', onKey);
        if (!openModals.length) document.body.classList.remove('modal-open');
        dropBackGuard();
        if (opener?.isConnected) opener.focus({ preventScroll: true });
        resolve(v);
      },
      async requestClose() {
        if (asking) return;
        if (isDirty?.()) {
          asking = true;
          const ok = await confirmBox('Quitter sans enregistrer les modifications ?', 'Quitter', 'Continuer la saisie');
          asking = false;
          if (!ok) return;
        }
        me.close(null);
      },
    };
    const onKey = (e) => { if (e.key === 'Escape' && openModals[openModals.length - 1] === me) { e.stopImmediatePropagation(); me.requestClose(); } };
    document.addEventListener('keydown', onKey);
    back.querySelector('[data-close]').onclick = () => me.requestClose();
    back.addEventListener('mousedown', (e) => { if (e.target === back) me.requestClose(); });
    const b = back.querySelector('.body');
    if (typeof body === 'string') b.innerHTML = body; else b.appendChild(body);
    const f = back.querySelector('footer');
    for (const a of actions) {
      const btn = el(`<button class="btn ${a.cls || ''}">${esc(a.label)}</button>`);
      btn.onclick = async () => {
        if (!a.onClick) return me.close(a.value ?? null);
        btn.disabled = true;
        try {
          const v = await a.onClick();
          if (v !== false) me.close(v ?? true);
        } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
      };
      f.appendChild(btn);
    }
    // Entrée dans l'intitulé = enregistrer
    b.querySelector('[data-enter]')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); f.querySelector('.btn.primary')?.click(); }
    });
    openModals.push(me);
    addBackGuard();
    document.body.classList.add('modal-open');
    document.body.appendChild(back);
    const first = back.querySelector('input[type=text]');
    if (first && window.matchMedia('(pointer:fine)').matches) first.focus();
  });
}

export async function confirmBox(text, okLabel = 'Supprimer', cancelLabel = 'Annuler') {
  return !!(await modal({ title: 'Confirmer', body: `<p>${esc(text)}</p>`, actions: [
    { label: cancelLabel, value: false }, { label: okLabel, cls: 'primary', value: true }] }));
}
