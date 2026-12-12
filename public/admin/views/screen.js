import { api, el, esc, emojiField, guard, toast, modal, confirmBox, fmtDay, todayKey } from '../core.js';

export default async function screen(view) {
  const [messages, settings] = await Promise.all([api('GET', '/messages'), api('GET', '/settings')]);
  const url = `${location.origin}/display`;

  view.innerHTML = `
    <div class="page-head">
      <div><h1>📺 Écran de la maison</h1><div class="muted">Petits mots affichés en grand sur la tablette du salon.</div></div>
      <div class="actions"><a class="btn" href="/display" target="_blank">Ouvrir l'écran ↗</a><button class="btn primary" id="add">＋ Message</button></div>
    </div>
    <div class="grid grid-2">
      <section class="card"><h2 style="margin-bottom:8px">💬 Messages</h2><div id="msgs"></div></section>
      <section class="card stack">
        <h2>Réglages de l'écran</h2>
        <label class="field">Titre affiché<input type="text" data-k="title" value="${esc(settings.title)}" maxlength="60"></label>
        <div class="row">
          <label class="field" style="flex:1">🌙 Mode nuit à partir de<input type="time" data-k="night_start" value="${esc(settings.night_start || '')}"></label>
          <label class="field" style="flex:1">☀️ jusqu'à<input type="time" data-k="night_end" value="${esc(settings.night_end || '')}"></label>
        </div>
        <label class="field">Montrer le programme de demain à partir de<input type="time" data-k="show_tomorrow_from" value="${esc(settings.show_tomorrow_from || '')}"></label>
        <label class="check"><input type="checkbox" data-k="show_weather" ${settings.show_weather ? 'checked' : ''}> 🌦️ Afficher la météo</label>
        <button class="btn primary" id="save" style="align-self:flex-start">Enregistrer</button>
        <hr style="border:0;border-top:1px solid var(--line);width:100%">
        <div class="small muted">Adresse à ouvrir sur la tablette (mot de passe défini dans le docker-compose) :</div>
        <code style="font-size:1rem;font-weight:700">${esc(url)}</code>
        <div class="small muted">Astuce : dans Chrome Android, menu ⋮ → « Ajouter à l'écran d'accueil » pour un affichage plein écran, et activez « Rester activé » dans les options développeur.</div>
      </section>
    </div>`;

  view.querySelector('#save').onclick = async () => {
    const v = (k) => view.querySelector(`[data-k=${k}]`);
    await guard(() => api('PUT', '/settings', {
      title: v('title').value, night_start: v('night_start').value || null, night_end: v('night_end').value || null,
      show_tomorrow_from: v('show_tomorrow_from').value || null, show_weather: v('show_weather').checked,
    }));
    toast('Enregistré ✓');
  };
  view.querySelector('#add').onclick = () => edit();

  const box = view.querySelector('#msgs');
  function list() {
    box.innerHTML = '';
    if (!messages.length) box.innerHTML = '<div class="empty"><span class="big">💬</span>Aucun message</div>';
    const tk = todayKey();
    for (const m of messages) {
      const active = (!m.start_date || m.start_date <= tk) && (!m.end_date || m.end_date >= tk);
      const period = m.start_date || m.end_date
        ? `${m.start_date ? `du ${fmtDay(m.start_date, { day: 'numeric', month: 'short' })} ` : ''}${m.end_date ? `au ${fmtDay(m.end_date, { day: 'numeric', month: 'short' })}` : ''}`
        : 'permanent';
      const r = el(`<div class="list-row" style="cursor:pointer;${active ? '' : 'opacity:.5'}"><span style="font-size:1.6rem">${esc(m.icon)}</span>
        <div style="flex:1"><b>${esc(m.text)}</b><div class="small muted">${esc(period)}${active ? '' : ' · inactif'}</div></div></div>`);
      r.onclick = () => edit(m);
      box.appendChild(r);
    }
  }
  list();

  async function edit(m = null) {
    const body = el('<div class="stack"></div>');
    const emoji = emojiField(m ? m.icon : '💬');
    const text = el(`<label class="field">Message<textarea maxlength="280" placeholder="Ex. : Mamie vient dîner samedi 🎉">${esc(m ? m.text : '')}</textarea></label>`);
    const dates = el(`<div class="row"><label class="field" style="flex:1">À partir du<input type="date" value="${esc(m?.start_date || '')}"></label>
      <label class="field" style="flex:1">Jusqu'au<input type="date" value="${esc(m?.end_date || '')}"></label></div>`);
    body.append(emoji.node, text, dates, el('<div class="small muted">Sans dates, le message reste affiché jusqu\'à sa suppression.</div>'));
    const collect = () => {
      const [s, e] = dates.querySelectorAll('input');
      return { text: text.querySelector('textarea').value, icon: emoji.value(), start_date: s.value || null, end_date: e.value || null };
    };
    const actions = [];
    if (m) actions.push({ label: '🗑️ Supprimer', cls: 'danger left', onClick: async () => {
      if (!(await confirmBox('Supprimer ce message ?'))) return false;
      await api('DELETE', `/messages/${m.id}`);
    } });
    actions.push({ label: 'Enregistrer', cls: 'primary', onClick: async () => {
      if (m) await api('PUT', `/messages/${m.id}`, collect()); else await api('POST', '/messages', collect());
    } });
    if (await modal({ title: m ? 'Modifier le message' : 'Nouveau message', body, actions })) {
      messages.splice(0, messages.length, ...(await api('GET', '/messages')));
      list();
    }
  }
}
