import { api, state, el, esc, emojiField, guard, toast, modal, confirmBox, loadMembers, fmtDay } from '../core.js';
import { pushSupported, currentSubscription, subscribe, unsubscribe, isIOS, isStandalone } from '../push-client.js';

export default async function settings(view) {
  const [users, settingsData, holidays] = await Promise.all([api('GET', '/users'), api('GET', '/settings'), api('GET', '/holidays')]);

  view.innerHTML = `
    <div class="page-head"><h1>⚙️ Réglages</h1></div>
    <div class="grid grid-2">
      <section class="card"><div class="row" style="margin-bottom:8px"><h2>👨‍👩‍👧‍👧 La famille</h2><span class="spacer"></span><button class="btn small" id="add-member">＋ Ajouter</button></div><div id="members"></div></section>
      <section class="card stack"><h2>🔔 Notifications</h2><div id="push"></div>
        <div class="small muted">Choisir ce que chacun reçoit (type par type, entre parents, heures calmes, pause, historique) :</div>
        <a class="btn" href="#/notifications" style="align-self:flex-start">🔔 Réglages des notifications ›</a></section>
      <section class="card stack"><h2>👤 Comptes parents</h2><div id="users"></div></section>
      <section class="card"><div class="row" style="margin-bottom:8px"><h2>🌴 Vacances scolaires</h2><span class="spacer"></span>
        <button class="btn small" id="import">⬇️ Importer (zone de Clermont)</button><button class="btn small" id="add-hol">＋</button></div>
        <div class="small muted" style="margin-bottom:6px">Les routines « période scolaire » sont masquées pendant ces périodes et les jours fériés.</div>
        <div id="hols"></div></section>
      <section class="card stack" id="install-card"><h2>📱 Installer l'appli</h2><div id="install"></div></section>
    </div>`;

  // ----- membres -----
  const mbox = view.querySelector('#members');
  const drawMembers = () => {
    mbox.innerHTML = '';
    for (const m of state.members) {
      const r = el(`<div class="member-card"><span style="font-size:2.2rem;text-align:center;border-radius:50%;background:${esc(m.color)}33">${esc(m.avatar)}</span>
        <div><b>${esc(m.name)}</b><div class="small muted">${m.role === 'parent' ? 'Parent' : 'Enfant'}</div></div>
        <button class="btn small">Modifier</button></div>`);
      r.querySelector('button').onclick = () => editMember(m);
      mbox.appendChild(r);
    }
  };
  drawMembers();
  view.querySelector('#add-member').onclick = () => editMember();

  async function editMember(m = null) {
    const body = el('<div class="stack"></div>');
    const emoji = emojiField(m ? m.avatar : '🙂');
    const fields = el(`<div class="stack">
      <label class="field">Prénom<input type="text" data-k="name" maxlength="40" value="${esc(m?.name || '')}"></label>
      <div class="row"><label class="field" style="flex:1">Rôle<select data-k="role"><option value="parent">Parent</option><option value="enfant">Enfant</option></select></label>
      <label class="field">Couleur<input type="color" data-k="color" value="${esc(m?.color || '#9ece6a')}"></label>
      <label class="field" style="width:90px">Ordre<input type="number" data-k="position" value="${m?.position ?? state.members.length}"></label></div>
      <div class="row"><label class="field" style="flex:1">Date de naissance<input type="date" data-k="birthdate" value="${esc(m?.birthdate || '')}"></label>
      <label class="field" style="flex:1">Poids (kg)<input type="text" inputmode="decimal" data-k="weight_kg" placeholder="ex. 18,5" value="${esc(m?.weight_kg != null ? String(m.weight_kg).replace('.', ',') : '')}"></label></div>
      <div class="small muted">Date de naissance et poids servent au suivi santé (pipettes dose-poids).</div>
      <label class="check"><input type="checkbox" data-k="growth_tracking" ${(m ? m.growth_tracking : true) ? 'checked' : ''}> 📏 Suivi de croissance (poids, taille, IMC) dans Santé</label></div>`);
    fields.querySelector('[data-k=role]').value = m?.role || 'enfant';
    body.append(el('<label class="field">Avatar</label>'), emoji.node, fields);
    const collect = () => {
      const v = (k) => fields.querySelector(`[data-k=${k}]`).value;
      return { name: v('name'), role: v('role'), color: v('color'), position: Number(v('position')), avatar: emoji.value(),
        birthdate: v('birthdate') || null, weight_kg: v('weight_kg') || null,
        growth_tracking: fields.querySelector('[data-k=growth_tracking]').checked };
    };
    const actions = [];
    if (m) actions.push({ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
      if (!(await confirmBox(`Supprimer ${m.name} ? Ses routines restent mais ne lui seront plus attribuées. Son historique santé (températures, médicaments) sera effacé.`))) return false;
      await api('DELETE', `/members/${m.id}`);
    } });
    actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
      if (m) await api('PUT', `/members/${m.id}`, collect()); else await api('POST', '/members', collect());
    } });
    if (await modal({ title: m ? `Modifier ${m.name}` : 'Nouveau membre', body, actions })) {
      await loadMembers();
      drawMembers();
      toast('Enregistré ✓');
    }
  }

  // ----- comptes -----
  const ubox = view.querySelector('#users');
  for (const u of users) {
    const r = el(`<div class="list-row">${u.picture ? `<img class="avatar-img" src="${esc(u.picture)}" referrerpolicy="no-referrer" alt="">` : '👤'}
      <div style="flex:1;min-width:0"><b>${esc(u.name || u.email)}</b><div class="small muted">${esc(u.email)}</div></div>
      <select style="width:auto"><option value="">—</option>${state.members.filter((m) => m.role === 'parent')
        .map((m) => `<option value="${m.id}" ${u.member_id === m.id ? 'selected' : ''}>${esc(m.avatar)} ${esc(m.name)}</option>`).join('')}</select></div>`);
    r.querySelector('select').onchange = async (e) => {
      await guard(() => api('PUT', `/users/${encodeURIComponent(u.email)}`, { member_id: e.target.value || null }));
      toast('Enregistré ✓');
    };
    ubox.appendChild(r);
  }
  ubox.appendChild(el('<div class="small muted">Chaque compte reçoit les rappels qui le concernent et ceux des personnes suivies (🔔 Notifications).</div>'));

  // ----- notifications -----
  const pbox = view.querySelector('#push');
  async function drawPush() {
    pbox.innerHTML = '';
    if (!pushSupported()) {
      pbox.appendChild(el(`<div class="small">${isIOS() && !isStandalone()
        ? '📱 Sur iPhone, installez d\'abord l\'appli sur l\'écran d\'accueil (bouton Partager → « Sur l\'écran d\'accueil »), puis rouvrez-la depuis l\'icône.'
        : 'Ce navigateur ne gère pas les notifications push.'}</div>`));
      return;
    }
    const sub = await currentSubscription().catch(() => null);
    const row = el(`<div class="row"><span>${sub ? '✅ Activées sur cet appareil' : Notification.permission === 'denied' ? '🚫 Bloquées dans le navigateur' : '❌ Désactivées sur cet appareil'}</span><span class="spacer"></span></div>`);
    if (sub) {
      const test = el('<button class="btn small">Tester</button>');
      test.onclick = async () => { const r = await guard(() => api('POST', '/push/test')); toast(r.sent ? 'Notification envoyée' : 'Aucun appareil joignable', !r.sent); };
      const off = el('<button class="btn small danger">Désactiver</button>');
      off.onclick = async () => { await guard(unsubscribe); drawPush(); };
      row.append(test, off);
    } else if (Notification.permission !== 'denied') {
      const on = el('<button class="btn primary small">Activer</button>');
      on.onclick = async () => { await guard(subscribe); toast('Notifications activées 🔔'); drawPush(); };
      row.append(on);
    }
    pbox.appendChild(row);
  }
  drawPush();

  // ----- vacances -----
  const hbox = view.querySelector('#hols');
  const drawHols = (list) => {
    hbox.innerHTML = '';
    if (!list.length) hbox.innerHTML = '<div class="empty small">Aucune période</div>';
    for (const h of list) {
      const r = el(`<div class="list-row"><span>🌴</span><div style="flex:1"><b>${esc(h.label)}</b>
        <div class="small muted">du ${esc(fmtDay(h.start_date, { day: 'numeric', month: 'short', year: 'numeric' }))} au ${esc(fmtDay(h.end_date, { day: 'numeric', month: 'short', year: 'numeric' }))}${h.source === 'import' ? ' · importé' : ''}</div></div>
        <button class="icon-btn" title="Supprimer">🗑️</button></div>`);
      r.querySelector('button').onclick = async () => drawHols(await guard(() => api('DELETE', `/holidays/${h.id}`)));
      hbox.appendChild(r);
    }
  };
  drawHols(holidays);
  view.querySelector('#import').onclick = async (e) => {
    e.target.disabled = true;
    try {
      const r = await guard(() => api('POST', '/holidays/import'));
      drawHols(r.holidays);
      toast(`${r.imported} périodes importées`);
    } finally { e.target.disabled = false; }
  };
  view.querySelector('#add-hol').onclick = async () => {
    const body = el(`<div class="stack"><label class="field">Libellé<input type="text" value="Vacances" maxlength="80"></label>
      <div class="row"><label class="field" style="flex:1">Du<input type="date"></label><label class="field" style="flex:1">Au (inclus)<input type="date"></label></div></div>`);
    const res = await modal({ title: 'Ajouter une période', body, actions: [{ label: 'Ajouter', cls: 'primary', onClick: async () => {
      const [l, s, e] = body.querySelectorAll('input');
      return api('POST', '/holidays', { label: l.value, start_date: s.value, end_date: e.value || s.value });
    } }] });
    if (Array.isArray(res)) drawHols(res);
  };

  // ----- installation -----
  const ibox = view.querySelector('#install');
  const drawInstall = () => {
    ibox.innerHTML = '';
    if (isStandalone()) { ibox.appendChild(el('<div>✅ L\'appli est installée.</div>')); return; }
    if (window.__installPrompt) {
      const b = el('<button class="btn primary">📲 Installer sur cet appareil</button>');
      b.onclick = async () => { window.__installPrompt.prompt(); await window.__installPrompt.userChoice; window.__installPrompt = null; drawInstall(); };
      ibox.appendChild(b);
    } else if (isIOS()) {
      ibox.appendChild(el('<div class="small">Dans Safari : bouton <b>Partager</b> → <b>Sur l\'écran d\'accueil</b>.</div>'));
    } else {
      ibox.appendChild(el('<div class="small">Dans le menu du navigateur : <b>Installer l\'application</b> / <b>Ajouter à l\'écran d\'accueil</b>.</div>'));
    }
  };
  drawInstall();
  const onInstallable = () => drawInstall();
  document.addEventListener('installable', onInstallable);
  return () => document.removeEventListener('installable', onInstallable);
}
