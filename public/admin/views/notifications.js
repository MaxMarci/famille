// 🔔 Centre de notifications : par compte, chaque type activable, heures calmes, pause, personnes suivies, historique
import { api, state, el, esc, guard, toast, confirmBox } from '../core.js';
import { pushSupported, currentSubscription, subscribe, unsubscribe, isIOS, isStandalone } from '../push-client.js';

const S = { data: null, email: null, openHistory: false };
const STATUS = {
  sent: ['✅', 'Envoyée'], quiet: ['🌙', 'Heures calmes'], paused: ['⏸️', 'En pause'], nodevice: ['📵', 'Aucun appareil'],
  test: ['🧪', 'Essai'], failed: ['⚠️', 'Échec d\'envoi'], off: ['🔕', 'Désactivée'], filtered: ['➖', 'Filtrée'],
};
const short = (ua) => {
  if (!ua) return 'Appareil';
  const os = /android/i.test(ua) ? 'Android' : /iphone|ipad/i.test(ua) ? 'iPhone / iPad' : /windows/i.test(ua) ? 'Windows' : /mac os/i.test(ua) ? 'Mac' : /linux/i.test(ua) ? 'Linux' : '';
  const br = /edg\//i.test(ua) ? 'Edge' : /firefox/i.test(ua) ? 'Firefox' : /chrome/i.test(ua) ? 'Chrome' : /safari/i.test(ua) ? 'Safari' : '';
  return [os, br].filter(Boolean).join(' · ') || 'Appareil';
};
const when = (iso) => {
  const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso.replace(' ', 'T')}Z`);
  const today = new Date().toDateString() === d.toDateString();
  return today ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

async function load() {
  S.data = await api('GET', `/notifications?email=${encodeURIComponent(S.email)}`);
}
async function call(method, path, body) {
  S.data = await guard(() => api(method, `/notifications${path}`, { ...body, email: S.email }));
  draw();
}

let VIEW = null;
function draw() {
  const v = VIEW; const d = S.data;
  if (!v || !d) return;
  const isMe = S.email === state.me.email;
  const who = d.accounts.find((a) => a.email === S.email);
  const st = d.settings;
  const kidsAndAll = state.members;

  v.innerHTML = `
    <div class="page-head"><div><h1>🔔 Notifications</h1><div class="muted small">Ce que chacun reçoit, et quand</div></div></div>
    ${d.accounts.length > 1 ? `<div class="chips" style="margin-bottom:14px">${d.accounts.map((a) => {
      const m = state.memberMap.get(a.member_id);
      return `<button class="chip ${a.email === S.email ? 'on' : ''}" data-acc="${esc(a.email)}" style="--c:${m ? m.color : 'var(--accent)'}">
        <span class="av">${m ? esc(m.avatar) : '👤'}</span>${esc(a.name)}${a.email === state.me.email ? ' (moi)' : ''}${a.devices ? '' : ' · 📵'}</button>`;
    }).join('')}</div>` : ''}
    ${!isMe ? `<div class="banner small" style="margin-bottom:14px">Tu modifies les réglages de <b>${esc(who ? who.name : S.email)}</b> : ils s'appliquent à ses téléphones.</div>` : ''}

    <div class="grid grid-2 nt-top">
      <section class="card stack"><h2>📱 Appareils</h2>
        <div id="nt-device"></div>
        ${d.devices.length ? d.devices.map((x) => `<div class="list-row"><span>📲</span><div style="flex:1"><b>${esc(short(x.user_agent))}</b>
          <div class="small muted">depuis le ${esc(new Date(x.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }))}</div></div>
          <button class="icon-btn" data-rmdev="${esc(x.endpoint)}" title="Retirer cet appareil">🗑️</button></div>`).join('')
        : `<div class="empty small">Aucun appareil : ${isMe ? 'active les notifications sur ce téléphone' : `${esc(who ? who.name : '')} doit activer les notifications sur son téléphone`}.</div>`}
      </section>

      <section class="card stack"><h2>⏸️ Pause & heures calmes</h2>
        ${st.paused
          ? `<div class="nt-pause on"><span>⏸️ <b>En pause</b> jusqu'à ${esc(when(st.pause_until))}</span><button class="btn small primary" data-pause="">▶️ Reprendre</button></div>`
          : `<div class="nt-pause"><span class="small muted">Couper tout :</span>
              <button class="btn small" data-pause="60">1 h</button><button class="btn small" data-pause="180">3 h</button>
              <button class="btn small" data-pause="morning">Jusqu'à demain</button></div>`}
        <label class="check"><input type="checkbox" data-set="quiet_on" ${st.quiet_on ? 'checked' : ''}> 🌙 Heures calmes</label>
        <div class="row nt-quiet ${st.quiet_on ? '' : 'dim'}"><span class="small">de</span><input type="time" data-set="quiet_start" value="${esc(st.quiet_start)}">
          <span class="small">à</span><input type="time" data-set="quiet_end" value="${esc(st.quiet_end)}"></div>
        <div class="stack nt-quiet ${st.quiet_on ? '' : 'dim'}" style="gap:6px">
          <span class="small muted">Laisser passer pendant les heures calmes :</span>
          <label class="check"><input type="checkbox" data-set="quiet_allow_scheduled" ${st.quiet_allow_scheduled ? 'checked' : ''}> ⏰ Les rappels programmés (routines, tâches, traitements, bilan)</label>
          <label class="check"><input type="checkbox" data-set="quiet_allow_health" ${st.quiet_allow_health ? 'checked' : ''}> 🌡️ Les alertes santé (médicament donné, température, prise possible)</label>
        </div>
      </section>
    </div>

    <section class="card stack" style="margin-top:16px"><h2>👀 Personnes suivies</h2>
      <div class="small muted">Rappels et alertes santé reçus pour ces personnes. Ceux de ${isMe ? 'tes' : 'ses'} propres routines et traitements arrivent toujours.</div>
      <div class="chips">${kidsAndAll.map((m) => {
        const own = who && who.member_id === m.id;
        return `<button class="chip ${st.members.includes(m.id) || own ? 'on' : ''}" data-follow="${m.id}" ${own ? 'disabled' : ''} style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`;
      }).join('')}</div>
    </section>

    <div class="nt-groups">${d.groups.map((g) => {
      const types = d.types.filter((t) => t.group === g.id);
      if (!types.length) return '';
      const on = types.filter((t) => t.enabled).length;
      return `<section class="card nt-group">
        <div class="row nt-ghead"><h2>${g.icon} ${esc(g.label)}</h2><span class="spacer"></span>
          <span class="small muted">${on}/${types.length}</span>
          <button class="btn small ghost" data-group="${g.id}" data-on="${on ? 0 : 1}">${on ? 'Tout couper' : 'Tout activer'}</button></div>
        ${g.desc ? `<div class="small muted">${esc(g.desc)}</div>` : ''}
        ${types.map((t) => `<div class="nt-type ${t.enabled ? '' : 'off'}">
          <label class="nt-switch"><input type="checkbox" data-type="${t.id}" ${t.enabled ? 'checked' : ''}><span></span></label>
          <div class="nt-txt"><b>${t.icon} ${esc(t.label)}</b>${t.desc ? `<div class="small muted">${esc(t.desc)}</div>` : ''}
            ${t.enabled ? t.options.map((o) => `<label class="nt-opt small">${esc(o.label)}
              <select data-opt="${t.id}" data-key="${o.key}">${o.choices.map(([val, lbl]) => `<option value="${esc(val)}" ${t.values[o.key] === val ? 'selected' : ''}>${esc(lbl)}</option>`).join('')}</select></label>`).join('') : ''}
            ${t.id === 'digest' ? `<label class="nt-opt small">Heure (toute la famille) <input type="time" data-house="morning_digest" value="${esc(d.household.morning_digest || '')}"></label>` : ''}
            ${t.id === 'temp_reminder' ? `<label class="nt-opt small">Délai (toute la famille) <select data-house="temp_reminder_h">${[2, 3, 4, 6, 8].map((n) => `<option value="${n}" ${Number(d.household.temp_reminder_h) === n ? 'selected' : ''}>${n} h après une mesure ≥ 38 °C</option>`).join('')}</select></label>` : ''}
          </div>
          <button class="icon-btn nt-try" data-try="${t.id}" title="Recevoir un exemple">🧪</button>
        </div>`).join('')}
      </section>`;
    }).join('')}</div>

    <section class="card stack" style="margin-top:16px">
      <div class="row"><h2>🕘 Historique</h2><span class="spacer"></span>
        ${d.history.length ? '<button class="btn small ghost" data-clear-hist>Effacer</button>' : ''}</div>
      <div class="small muted">Les 30 derniers jours : ce qui a été envoyé, et ce qui a été retenu (heures calmes, pause, pas d'appareil).</div>
      <div class="nt-hist">${d.history.length ? d.history.slice(0, S.openHistory ? 60 : 12).map((h) => {
        const [ico, lbl] = STATUS[h.status] || ['•', h.status];
        return `<a class="nt-h ${h.status}" ${h.url ? `href="${esc(h.url)}"` : ''}><span class="nt-hico" title="${esc(lbl)}">${ico}</span>
          <div style="flex:1;min-width:0"><b>${esc(h.title || '')}</b><div class="small muted nt-hbody">${esc((h.body || '').split('\n')[0])}</div></div>
          <div class="small muted nt-hwhen">${esc(when(h.at))}${h.status !== 'sent' ? `<br><span class="nt-hst">${esc(lbl)}</span>` : ''}</div></a>`;
      }).join('') : '<div class="empty small">Rien pour l\'instant</div>'}</div>
      ${d.history.length > 12 && !S.openHistory ? '<button class="btn small ghost" data-more-hist style="align-self:center">Voir plus</button>' : ''}
    </section>`;

  drawDevice(v.querySelector('#nt-device'), isMe);
  bind(v);
}

async function drawDevice(box, isMe) {
  if (!isMe) { box.innerHTML = ''; return; }
  if (!pushSupported()) {
    box.innerHTML = `<div class="small">${isIOS() && !isStandalone()
      ? '📱 Sur iPhone : installe d\'abord l\'appli sur l\'écran d\'accueil (Partager → « Sur l\'écran d\'accueil »), puis rouvre-la depuis l\'icône.'
      : 'Ce navigateur ne gère pas les notifications push.'}</div>`;
    return;
  }
  const sub = await currentSubscription().catch(() => null);
  const row = el(`<div class="row nt-this"><span>${sub ? '✅ <b>Activées sur cet appareil</b>' : Notification.permission === 'denied' ? '🚫 Bloquées dans le navigateur' : '❌ Pas encore activées ici'}</span><span class="spacer"></span></div>`);
  if (sub) {
    const test = el('<button class="btn small">Tester</button>');
    test.onclick = async () => { const r = await guard(() => api('POST', '/push/test')); toast(r.sent ? 'Notification envoyée' : 'Aucun appareil joignable', !r.sent); };
    const off = el('<button class="btn small danger">Désactiver</button>');
    off.onclick = async () => { await guard(unsubscribe); await load(); draw(); };
    row.append(test, off);
  } else if (Notification.permission !== 'denied') {
    const on = el('<button class="btn primary small">🔔 Activer</button>');
    on.onclick = async () => { await guard(subscribe); toast('Notifications activées 🔔'); await load(); draw(); };
    row.append(on);
  } else {
    row.append(el('<span class="small muted">Autorise-les dans les réglages du site du navigateur.</span>'));
  }
  box.replaceChildren(row);
}

function bind(v) {
  v.querySelectorAll('[data-acc]').forEach((b) => { b.onclick = async () => { S.email = b.dataset.acc; await load(); draw(); }; });
  v.querySelectorAll('[data-pause]').forEach((b) => {
    b.onclick = () => call('PUT', '/settings', { pause: b.dataset.pause ? (b.dataset.pause === 'morning' ? 'morning' : Number(b.dataset.pause)) : null })
      .then(() => toast(b.dataset.pause ? '⏸️ Notifications en pause' : '▶️ Notifications reprises'));
  });
  v.querySelectorAll('[data-set]').forEach((i) => {
    i.onchange = () => call('PUT', '/settings', { [i.dataset.set]: i.type === 'checkbox' ? i.checked : i.value });
  });
  v.querySelectorAll('[data-follow]').forEach((b) => {
    b.onclick = () => {
      const id = Number(b.dataset.follow);
      const cur = new Set(S.data.settings.members);
      if (cur.has(id)) cur.delete(id); else cur.add(id);
      call('PUT', '/settings', { members: [...cur] });
    };
  });
  v.querySelectorAll('[data-type]').forEach((i) => { i.onchange = () => call('PUT', `/types/${i.dataset.type}`, { enabled: i.checked }); });
  v.querySelectorAll('[data-opt]').forEach((s) => { s.onchange = () => call('PUT', `/types/${s.dataset.opt}`, { opts: { [s.dataset.key]: s.value } }); });
  v.querySelectorAll('[data-group]').forEach((b) => { b.onclick = () => call('PUT', `/groups/${b.dataset.group}`, { enabled: b.dataset.on === '1' }); });
  v.querySelectorAll('[data-house]').forEach((i) => {
    i.onchange = () => call('PUT', '/household', { [i.dataset.house]: i.value || null }).then(() => toast('Enregistré pour toute la famille ✓'));
  });
  v.querySelectorAll('[data-try]').forEach((b) => {
    b.onclick = async () => {
      const r = await guard(() => api('POST', `/notifications/test/${b.dataset.try}`, { email: S.email }));
      toast(r.sent ? '🧪 Exemple envoyé' : 'Aucun appareil joignable pour ce compte', !r.sent);
      await load(); draw();
    };
  });
  v.querySelectorAll('[data-rmdev]').forEach((b) => {
    b.onclick = async () => {
      if (!(await confirmBox('Cet appareil ne recevra plus de notifications.', 'Retirer'))) return;
      call('DELETE', '/devices', { endpoint: b.dataset.rmdev });
    };
  });
  v.querySelector('[data-clear-hist]')?.addEventListener('click', async () => {
    if (await confirmBox('Effacer l\'historique des notifications ?', 'Effacer')) call('DELETE', '/history', {});
  });
  v.querySelector('[data-more-hist]')?.addEventListener('click', () => { S.openHistory = true; draw(); });
}

export default async function notifications(view) {
  VIEW = view;
  S.email = S.email || state.me.email;
  await load();
  draw();
  const onVis = async () => { if (document.visibilityState === 'visible' && VIEW) { await load(); draw(); } };
  document.addEventListener('visibilitychange', onVis);
  return () => { VIEW = null; document.removeEventListener('visibilitychange', onVis); };
}
