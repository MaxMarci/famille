import { api, state, loadMembers, esc, toast, modal, el } from './core.js';
import today from './views/today.js';
import planning from './views/planning.js';
import tasks from './views/tasks.js';
import agendas from './views/agendas.js';
import screen from './views/screen.js';
import settings from './views/settings.js';
import health from './views/health.js';
import meals from './views/meals.js';
import activity from './views/activity.js';
import notifications from './views/notifications.js';
import expenses from './views/expenses.js';
import nutrition from './views/nutrition.js';
import budget from './views/budget.js';

const routes = { '': today, planning, taches: tasks, repas: meals, courses: meals, activite: activity, nutrition, notifications, depenses: expenses, comptes: budget, sante: health, agendas, ecran: screen, reglages: settings };
const NAMES = { '': 'today', planning: 'planning', taches: 'taches', repas: 'repas', courses: 'courses', activite: 'activite', nutrition: 'nutrition', notifications: 'notifications', depenses: 'depenses', comptes: 'comptes', sante: 'sante', agendas: 'agendas', ecran: 'ecran', reglages: 'reglages' };
// Barre du bas (téléphone) : Jour + 4 raccourcis au choix + Plus. Choix gardé sur chaque téléphone.
const BAR_MAX = 4;
const BAR_DEFAULT = ['taches', 'courses', 'depenses', 'sante'];
const navLinks = () => [...document.querySelectorAll('.nav a[data-route]')].filter((a) => !['today', 'more'].includes(a.dataset.route));
function barRoutes() {
  try {
    const v = JSON.parse(localStorage.getItem('nav_bar'));
    if (Array.isArray(v) && v.length) return v.slice(0, BAR_MAX);
  } catch { /* réglage illisible : valeurs par défaut */ }
  return BAR_DEFAULT;
}
function applyBar() {
  const bar = barRoutes();
  navLinks().forEach((a) => a.classList.toggle('in-bar', bar.includes(a.dataset.route)));
}
const isPhone = () => window.matchMedia('(max-width: 820px)').matches;
const view = document.getElementById('view');
let cleanup = null;
let turn = 0;
let running = Promise.resolve();

function markActive(name) {
  const tab = new URLSearchParams(location.hash.split('?')[1] || '').get('t');
  const active = name === 'repas' && tab === 'courses' ? 'courses' : (NAMES[name] || 'today');
  const inMore = isPhone() && active !== 'today' && !document.querySelector(`.nav a[data-route="${active}"]`)?.classList.contains('in-bar');
  document.querySelectorAll('.nav a').forEach((a) => {
    const on = a.dataset.route === active || (a.dataset.route === 'more' && inMore);
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
}

function routeName() {
  const name = location.hash.replace(/^#\/?/, '').split('?')[0];
  if (name !== 'courses') return name;
  history.replaceState(null, '', '#/repas?t=courses');
  return 'repas';
}

function render() {
  const mine = ++turn;
  markActive(routeName());
  const shown = view.firstElementChild;
  const loading = setTimeout(() => {
    // seulement si rien n'est encore affiché : une page peut être visible et finir de se charger
    if (mine === turn && view.firstElementChild === shown) view.innerHTML = '<div class="empty"><span class="big">⏳</span>Chargement…</div>';
  }, 150);
  // une page à la fois : la précédente finit de se charger (4 s au plus) puis se nettoie avant la suivante
  const before = Promise.race([running, new Promise((r) => { setTimeout(r, 4000); })]);
  running = before.then(async () => {
    if (typeof cleanup === 'function') cleanup();
    cleanup = null;
    if (mine !== turn) { clearTimeout(loading); return; }
    window.scrollTo(0, 0);
    try {
      cleanup = await (routes[routeName()] || today)(view);
    } catch (e) {
      if (mine === turn) view.innerHTML = `<div class="empty"><span class="big">😕</span><p>${esc(e.message)}</p><button class="btn primary" data-retry>Réessayer</button></div>`;
      view.querySelector('[data-retry]')?.addEventListener('click', render);
    } finally { clearTimeout(loading); }
  });
}

async function logout() {
  await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  location.href = '/login';
}

/** Téléphone : toutes les pages absentes de la barre, le choix des raccourcis et le compte. */
function openMore() {
  const tile = (a) => `<a href="${a.getAttribute('href')}" class="${a.classList.contains('active') ? 'on' : ''}"><span>${a.querySelector('.ico').firstChild.textContent}</span>${esc(a.querySelector('.lbl').textContent)}</a>`;
  const body = el(`<div class="stack" style="gap:14px"><div class="more-sheet">
    ${navLinks().filter((a) => !a.classList.contains('in-bar') && !a.classList.contains('hidden')).map(tile).join('')}
    ${state.me.modules?.meals ? '' : '<a href="#/repas"><span>🍽️</span>Repas (masqué)</a>'}</div>
    <div class="more-foot"><button class="btn" data-custom>✏️ Choisir mes raccourcis</button><button class="btn ghost" data-logout>Se déconnecter</button></div></div>`);
  const shut = () => body.closest('.modal-back')?.querySelector('[data-close]')?.click();
  body.querySelector('.more-sheet').addEventListener('click', (ev) => {
    const a = ev.target.closest('a'); if (!a) return;
    ev.preventDefault();
    shut();
    // remplace l'entrée d'historique de la fiche : « retour » revient à la page précédente
    location.replace(a.getAttribute('href'));
  });
  body.querySelector('[data-custom]').onclick = () => { shut(); customizeBar(); };
  body.querySelector('[data-logout]').onclick = logout;
  modal({ title: 'Plus', body, actions: [] });
}

function customizeBar() {
  let picked = navLinks().map((a) => a.dataset.route).filter((r) => barRoutes().includes(r));
  const body = el(`<div class="stack"><p class="muted small" style="margin:0">Jusqu'à ${BAR_MAX} raccourcis dans la barre du bas de ce téléphone. Le reste se trouve dans « Plus ».</p>
    <div class="bar-pick">${navLinks().filter((a) => !a.classList.contains('hidden')).map((a) => `<label class="check"><input type="checkbox" value="${a.dataset.route}" ${picked.includes(a.dataset.route) ? 'checked' : ''}>
      <span class="ico">${a.querySelector('.ico').firstChild.textContent}</span>${esc(a.querySelector('.lbl').textContent)}</label>`).join('')}</div></div>`);
  body.addEventListener('change', (e) => {
    const on = [...body.querySelectorAll('input:checked')].map((i) => i.value);
    if (on.length > BAR_MAX) { e.target.checked = false; toast(`${BAR_MAX} raccourcis au maximum : décochez-en un d'abord`, true); return; }
    picked = on;
  });
  modal({ title: 'Mes raccourcis', body, actions: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: () => {
    if (!picked.length) throw new Error('Choisissez au moins un raccourci');
    localStorage.setItem('nav_bar', JSON.stringify(picked));
    applyBar(); markActive(routeName());
    toast('Barre mise à jour ✓');
  } }] });
}

async function boot() {
  state.me = await api('GET', '/me');
  await loadMembers();
  const me = document.getElementById('me');
  me.innerHTML = `${state.me.picture ? `<img src="${esc(state.me.picture)}" alt="" referrerpolicy="no-referrer">` : '<span style="font-size:1.6rem">👤</span>'}
    <div style="min-width:0"><b>${esc(state.me.name || '')}</b><br><a href="#" id="logout" class="small">Se déconnecter</a></div>`;
  me.querySelector('#logout').onclick = (e) => { e.preventDefault(); logout(); };
  // module Repas : affiché ou non dans le menu (Repas → ⚙️)
  const applyModules = () => document.querySelector('.nav-meals').classList.toggle('hidden', !state.me.modules?.meals);
  applyModules();
  document.addEventListener('modules-changed', applyModules);
  applyBar();
  document.getElementById('nav-more').onclick = (e) => { e.preventDefault(); openMore(); };
  // clavier du téléphone ouvert : la barre du bas s'efface pour laisser voir le champ
  const typing = (t) => t.matches?.('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=color])');
  document.addEventListener('focusin', (e) => document.body.classList.toggle('typing', !!typing(e.target) && window.matchMedia('(pointer:coarse)').matches));
  document.addEventListener('focusout', () => document.body.classList.remove('typing'));
  window.addEventListener('hashchange', render);
  // pastille « articles à acheter » sur Courses (rafraîchie à chaque navigation et au retour dans l'appli)
  const shopCount = async () => {
    try {
      const { count } = await api('GET', '/meals/shopping/count');
      const b = document.getElementById('nav-shop-cnt');
      b.textContent = count > 99 ? '99+' : String(count);
      b.classList.toggle('hidden', !count);
    } catch { /* hors ligne */ }
  };
  window.addEventListener('hashchange', shopCount);
  document.addEventListener('shopping-changed', shopCount);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') shopCount(); });
  shopCount();
  render();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((e) => console.warn('SW', e));
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'navigate') location.hash = e.data.url.split('#')[1] || '/';
    });
  }
}

// Installation PWA (Android / desktop)
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__installPrompt = e;
  document.dispatchEvent(new Event('installable'));
});

boot().catch((e) => toast(e.message, true));
