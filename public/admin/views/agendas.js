import { api, state, el, esc, guard, toast } from '../core.js';

export default async function agendas(view) {
  const me = state.me;
  view.innerHTML = `
    <div class="page-head">
      <div><h1>📅 Agendas Google</h1><div class="muted">Les événements des agendas activés apparaissent dans le planning et sur l'écran.</div></div>
      <div class="actions"><button class="btn" id="sync">🔄 Synchroniser</button></div>
    </div>
    <div id="intro"></div>
    <section class="card"><div class="row" style="margin-bottom:6px"><h2>Agendas disponibles</h2><span class="spacer"></span>
      <button class="btn small" id="refresh">Actualiser la liste</button></div><div id="list"></div></section>`;

  const intro = view.querySelector('#intro');
  if (!me.googleConfigured) {
    intro.appendChild(el('<div class="banner"><span class="emo">⚠️</span><div>La connexion Google n\'est pas configurée sur le serveur (GOOGLE_CLIENT_ID).</div></div>'));
  } else if (!me.calendarLinked) {
    intro.appendChild(el(`<div class="banner"><span class="emo">🔗</span><div style="flex:1"><b>Autoriser la lecture de votre Google Agenda</b>
      <div class="small muted">Accès en lecture seule. Chaque parent peut connecter son propre compte.</div></div>
      <a class="btn primary" href="/auth/google/calendar">Connecter mon agenda</a></div>`));
  } else {
    intro.appendChild(el(`<div class="banner"><span class="emo">✅</span><div style="flex:1">Votre Google Agenda est connecté (${esc(me.email)}).</div>
      <a class="btn small" href="/auth/google/calendar">Reconnecter</a></div>`));
  }

  view.querySelector('#sync').onclick = async () => {
    const r = await guard(() => api('POST', '/calendars/sync'));
    const errs = r.result.filter((x) => x.error);
    toast(errs.length ? `Erreur : ${errs[0].error}` : `Synchronisé (${r.result.reduce((a, x) => a + (x.events || 0), 0)} événements)`, !!errs.length);
  };
  view.querySelector('#refresh').onclick = () => load(true);

  async function load(refresh) {
    const box = view.querySelector('#list');
    box.innerHTML = '<div class="empty">⏳</div>';
    const { calendars, error } = await api('GET', `/calendars${refresh ? '?refresh=1' : ''}`);
    if (error) toast(error, true);
    box.innerHTML = '';
    if (!calendars.length) {
      box.innerHTML = `<div class="empty"><span class="big">📭</span>${me.calendarLinked ? 'Cliquez sur « Actualiser la liste »' : 'Connectez d\'abord un agenda Google'}</div>`;
      return;
    }
    for (const c of calendars) {
      const row = el(`<div class="cal-row"><span class="dot" style="--c:${esc(c.color)}"></span>
        <div class="stack" style="gap:8px"><div><b>${esc(c.summary)}</b> <span class="small muted">${esc(c.email)}${c.last_sync ? ` · synchro ${esc(c.last_sync)} UTC` : ''}</span></div>
        <div class="row">
          <label class="check"><input type="checkbox" data-k="enabled" ${c.enabled ? 'checked' : ''}> Activé</label>
          <label class="check"><input type="checkbox" data-k="show_on_display" ${c.show_on_display ? 'checked' : ''}> 📺 Écran</label>
          <select data-k="member_id" style="width:auto"><option value="">— Toute la famille —</option>
            ${state.members.map((m) => `<option value="${m.id}" ${c.member_id === m.id ? 'selected' : ''}>${esc(m.avatar)} ${esc(m.name)}</option>`).join('')}</select>
          <input type="color" data-k="color" value="${esc(c.color)}"></div></div></div>`);
      const save = async () => {
        const v = (k) => row.querySelector(`[data-k=${k}]`);
        await guard(() => api('PUT', '/calendars', {
          id: c.id, email: c.email, enabled: v('enabled').checked, show_on_display: v('show_on_display').checked,
          member_id: v('member_id').value || null, color: v('color').value,
        }));
        row.querySelector('.dot').style.setProperty('--c', v('color').value);
        toast('Enregistré ✓');
      };
      row.querySelectorAll('[data-k]').forEach((i) => { i.onchange = save; });
      box.appendChild(row);
    }
  }
  await load(me.calendarLinked && !(await api('GET', '/calendars')).calendars.some((c) => c.email === me.email));
}
