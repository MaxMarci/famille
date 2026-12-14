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

const routes = { '': today, planning, taches: tasks, repas: meals, courses: meals, activite: activity, nutrition, notifications, depenses: expenses, sante: health, agendas, ecran: screen, reglages: settings };
const NAMES = { '': 'today', planning: 'planning', taches: 'taches', repas: 'repas', courses: 'courses', activite: 'activite', nutrition: 'nutrition', notifications: 'notifications', depenses: 'depenses', sante: 'sante', agendas: 'agendas', ecran: 'ecran', reglages: 'reglages' };
const SECONDARY = ['notifications', 'agendas', 'ecran', 'reglages'];
// sur téléphone, Planning et Repas passent aussi sous « Plus » pour laisser la place à Courses et Suivi
const PHONE_MORE = ['planning', 'repas'];
const isPhone = () => window.matchMedia('(max-width: 820px)').matches;
const view = document.getElementById('view');
let cleanup = null;

async function render() {
  let name = location.hash.replace(/^#\/?/, '').split('?')[0];
  if (name === 'courses') { history.replaceState(null, '', '#/repas?t=courses'); name = 'repas'; }
  const fn = routes[name] || today;
  const tab = new URLSearchParams(location.hash.split('?')[1] || '').get('t');
  const active = name === 'repas' && tab === 'courses' ? 'courses' : (NAMES[name] || 'today');
  const inMore = SECONDARY.includes(active) || (isPhone() && PHONE_MORE.includes(active));
  document.querySelectorAll('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === active || (a.dataset.route === 'more' && inMore)));
  if (typeof cleanup === 'function') cleanup();
  cleanup = null;
  view.innerHTML = '<div class="empty"><span class="big">⏳</span>Chargement…</div>';
  try {
    cleanup = await fn(view);
  } catch (e) {
    view.innerHTML = `<div class="empty"><span class="big">😕</span>${esc(e.message)}</div>`;
  }
  window.scrollTo(0, 0);
}

async function boot() {
  state.me = await api('GET', '/me');
  await loadMembers();
  const me = document.getElementById('me');
  me.innerHTML = `${state.me.picture ? `<img src="${esc(state.me.picture)}" alt="" referrerpolicy="no-referrer">` : '<span style="font-size:1.6rem">👤</span>'}
    <div style="min-width:0"><b>${esc(state.me.name || '')}</b><br><a href="#" id="logout" class="small">Se déconnecter</a></div>`;
  me.querySelector('#logout').onclick = async (e) => {
    e.preventDefault();
    await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
    location.href = '/login';
  };
  // module Repas : affiché ou non dans le menu (Repas → ⚙️)
  const applyModules = () => document.querySelector('.nav-meals').classList.toggle('hidden', !state.me.modules?.meals);
  applyModules();
  document.addEventListener('modules-changed', applyModules);
  // téléphone : Agendas, Écran et Réglages sont regroupés sous « Plus »
  document.getElementById('nav-more').onclick = (e) => {
    e.preventDefault();
    const body = el(`<div class="more-sheet">${[...document.querySelectorAll('.nav a.nav-phone-more:not(.hidden), .nav a.nav-secondary')].map((a) => `<a href="${a.getAttribute('href')}"><span>${a.querySelector('.ico').textContent}</span>${esc(a.querySelector('.lbl').textContent)}</a>`).join('')}
      ${state.me.modules?.meals ? '' : '<a href="#/repas"><span>🍽️</span>Repas (masqué du menu)</a>'}</div>`);
    body.addEventListener('click', (ev) => {
      const a = ev.target.closest('a'); if (!a) return;
      ev.preventDefault();
      body.closest('.modal-back')?.querySelector('[data-close]')?.click();
      location.hash = a.getAttribute('href');
    });
    modal({ title: 'Plus', body, actions: [] });
  };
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
