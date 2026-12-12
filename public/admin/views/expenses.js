// 💳 Dépenses — tickets de CB / de caisse : scan OCR, saisie en une ligne, pointage quand on fait les comptes
import { api, state, el, esc, modal, toast, guard, confirmBox, todayKey, addDays, fromKey } from '../core.js';
import { CATEGORIES, parseLine, guessCategory, fmtEUR } from '../expense-parse.mjs';

const CAT = new Map(CATEGORIES.map((c) => [c.id, c]));
const METHODS = [['cb', '💳 CB'], ['especes', '💶 Espèces'], ['cheque', '🧾 Chèque'], ['virement', '🏦 Virement'], ['autre', '• Autre']];
const S = {
  data: null,
  tab: 'open',              // open | done
  q: '',
  payer: null,
  cat: null,
  month: null,               // YYYY-MM (onglet « Pointées »)
  multi: false,
};
let VIEW = null;

const parents = () => state.members.filter((m) => m.role === 'parent');
const fmtDayLong = (k) => {
  const t = todayKey();
  if (k === t) return 'Aujourd\'hui';
  if (k === addDays(t, -1)) return 'Hier';
  return fromKey(k).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: k.slice(0, 4) === t.slice(0, 4) ? undefined : 'numeric' });
};
const fmtShort = (k) => fromKey(k).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const monthLabel = (ym) => new Date(`${ym}-15T12:00`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const receiptUrl = (rel) => `/api/expenses/receipt/${rel}`;
const sum = (list) => list.reduce((s, e) => s + e.amount_cents, 0) / 100;

/** Catégorie mémorisée pour ce commerçant (dernière / plus fréquente), sinon devinée. */
function categoryFor(merchant, text) {
  const k = (merchant || '').trim().toLowerCase();
  const mem = k && S.data.merchants.find((m) => m.merchant.toLowerCase() === k);
  return (mem && mem.category) || guessCategory(`${merchant || ''} ${text || ''}`) || null;
}

async function load() {
  S.data = await api('GET', `/expenses?months=${S.tab === 'done' ? 24 : 6}`);
}

// ------------------------------------------------------------------ photo : redimension + niveaux de gris (meilleure lecture, fichier léger)
async function prepareImage(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch {
    bmp = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = URL.createObjectURL(file); });
  }
  const max = 2000;
  const r = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * r); const h = Math.round(bmp.height * r);
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0, w, h);
  const img = g.getImageData(0, 0, w, h); const d = img.data;
  // niveaux de gris + étirement du contraste (2e et 98e centiles)
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; d[i] = y; hist[y]++; }
  const n = w * h; let lo = 0; let hi = 255; let acc = 0;
  for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.02) { lo = v; break; } }
  acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.02) { hi = v; break; } }
  const k = 255 / Math.max(30, hi - lo);
  for (let i = 0; i < d.length; i += 4) { const y = Math.max(0, Math.min(255, (d[i] - lo) * k)); d[i] = d[i + 1] = d[i + 2] = y; }
  g.putImageData(img, 0, 0);
  return new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
}
function pickPhoto(capture = true) {
  return new Promise((resolve) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = 'image/*';
    if (capture) i.setAttribute('capture', 'environment');
    i.onchange = () => resolve(i.files[0] || null);
    i.click();
  });
}
async function upload(blob, withOcr = true) {
  const r = await fetch(`/api/expenses/scan${withOcr ? '' : '?ocr=0'}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob, credentials: 'same-origin' });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Erreur ${r.status}`);
  return r.json();
}

// ------------------------------------------------------------------ fiche (nouvelle / modification / scan)
async function editExpense(exp = {}, scan = null) {
  const isNew = !exp.id;
  let receipt = exp.receipt || null;
  let ocrText = exp.ocr_text || '';
  let cat = exp.category || null;
  let payer = exp.payer_member_id ?? (isNew ? (state.me.member_id || null) : null);
  const merchants = S.data.merchants.map((m) => `<option value="${esc(m.merchant)}">`).join('');

  const body = el(`<div class="stack ex-form">
    <div class="ex-photo ${receipt || scan ? '' : 'empty'}">
      ${receipt ? `<img src="${esc(receiptUrl(receipt))}" alt="Ticket">` : ''}
      <div class="ex-photo-state small"></div>
      <div class="row ex-photo-btns"><button class="btn small" data-photo="cam">📷 ${receipt ? 'Reprendre' : 'Photo du ticket'}</button>
        <button class="btn small ghost" data-photo="file">🖼️ Galerie</button>
        ${receipt ? '<button class="btn small ghost" data-photo="rm">Retirer</button>' : ''}</div>
    </div>
    <div class="ex-amount"><input type="text" inputmode="decimal" data-f="amount" placeholder="0,00" value="${exp.amount != null ? String(exp.amount.toFixed(2)).replace('.', ',') : ''}"><span>€</span></div>
    <div class="grid ex-2">
      <label class="field">Date<input type="date" data-f="day" value="${esc(exp.day || todayKey())}" max="${addDays(todayKey(), 1)}"></label>
      <label class="field">Moyen<select data-f="method">${METHODS.map(([v, l]) => `<option value="${v}" ${(exp.method || 'cb') === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    </div>
    <label class="field">Commerçant<input type="text" data-f="merchant" list="ex-merchants" maxlength="80" placeholder="ex. Carrefour, Pharmacie…" value="${esc(exp.merchant || '')}" autocomplete="off"></label>
    <datalist id="ex-merchants">${merchants}</datalist>
    <label class="field">Objet <span class="muted small">(facultatif)</span><input type="text" data-f="label" maxlength="120" placeholder="ex. courses de la semaine, chaussures Eline" value="${esc(exp.label || '')}"></label>
    <div class="field">Catégorie<div class="chips ex-cats">${CATEGORIES.map((c) => `<button type="button" class="chip ${cat === c.id ? 'on' : ''}" data-cat="${c.id}"><span class="av">${c.icon}</span>${esc(c.label)}</button>`).join('')}</div></div>
    <div class="field">Payé par<div class="chips">${parents().map((m) => `<button type="button" class="chip ${payer === m.id ? 'on' : ''}" data-payer="${m.id}" style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`).join('')}
      <button type="button" class="chip ${payer == null ? 'on' : ''}" data-payer="">👪 Commun</button></div></div>
    <label class="field">Note <span class="muted small">(facultatif)</span><input type="text" data-f="note" maxlength="500" value="${esc(exp.note || '')}"></label>
    <details class="small ex-ocr ${ocrText ? '' : 'hidden'}"><summary>Texte lu sur le ticket</summary><pre></pre></details>
    ${!isNew ? `<div class="small muted">${exp.checked_at ? `✅ Pointée le ${esc(new Date(exp.checked_at).toLocaleDateString('fr-FR'))}` : '⏳ À pointer'} · ajoutée par ${esc((exp.created_by || '').split('@')[0])}</div>` : ''}
  </div>`);
  const $ = (s) => body.querySelector(s);
  const f = (k) => $(`[data-f="${k}"]`);
  const photoBox = $('.ex-photo');
  const stateBox = $('.ex-photo-state');
  $('.ex-ocr pre').textContent = ocrText;
  photoBox.addEventListener('click', (e) => { if (e.target.tagName === 'IMG') e.target.classList.toggle('zoom'); });

  const setCat = (id) => { cat = id; body.querySelectorAll('[data-cat]').forEach((b) => b.classList.toggle('on', b.dataset.cat === id)); };
  body.querySelectorAll('[data-cat]').forEach((b) => { b.onclick = () => setCat(cat === b.dataset.cat ? null : b.dataset.cat); });
  body.querySelectorAll('[data-payer]').forEach((b) => {
    b.onclick = () => { payer = b.dataset.payer ? Number(b.dataset.payer) : null; body.querySelectorAll('[data-payer]').forEach((x) => x.classList.toggle('on', x === b)); };
  });
  f('merchant').addEventListener('change', () => { if (!cat) setCat(categoryFor(f('merchant').value, f('label').value)); });

  const mark = (k, ok) => { const i = f(k); if (i && ok) { i.classList.add('ex-guessed'); i.title = 'Lu sur le ticket : à vérifier'; } };
  async function applyScan(promise) {
    photoBox.classList.remove('empty');
    photoBox.classList.add('busy');
    stateBox.innerHTML = '<span class="ex-spin"></span> Lecture du ticket…';
    try {
      const r = await promise;
      receipt = r.receipt;
      let img = photoBox.querySelector('img');
      if (!img) { img = document.createElement('img'); photoBox.prepend(img); }
      img.src = receiptUrl(r.receipt);
      if (r.ocr && r.guess) {
        const g = r.guess;
        ocrText = r.text;
        $('.ex-ocr pre').textContent = r.text;
        $('.ex-ocr').classList.toggle('hidden', !r.text);
        const filled = [];
        if (g.amount != null && !f('amount').value) { f('amount').value = g.amount.toFixed(2).replace('.', ','); mark('amount', true); filled.push('montant'); }
        if (g.date && (!exp.id)) { f('day').value = g.date; mark('day', true); filled.push('date'); }
        if (g.merchant && !f('merchant').value) { f('merchant').value = g.merchant; mark('merchant', true); filled.push('commerçant'); }
        if (!cat) setCat(categoryFor(f('merchant').value, r.text) || g.category);
        stateBox.innerHTML = filled.length
          ? `🔎 Lu : <b>${filled.join(', ')}</b> — vérifie avant d'enregistrer`
          : '🤔 Ticket peu lisible : complète à la main (la photo est gardée)';
      } else {
        stateBox.textContent = S.data.ocr ? '🤔 Ticket illisible : complète à la main (la photo est gardée)' : '📎 Photo jointe (lecture automatique non installée sur le serveur)';
      }
      if (!f('amount').value) f('amount').focus();
    } catch (e) {
      stateBox.textContent = `⚠️ ${e.message}`;
    } finally { photoBox.classList.remove('busy'); }
  }
  body.querySelectorAll('[data-photo]').forEach((b) => {
    b.onclick = async () => {
      if (b.dataset.photo === 'rm') { receipt = null; photoBox.querySelector('img')?.remove(); photoBox.classList.add('empty'); stateBox.textContent = ''; b.remove(); return; }
      const file = await pickPhoto(b.dataset.photo === 'cam');
      if (file) applyScan(prepareImage(file).then((blob) => upload(blob, true)));
    };
  });
  if (scan) applyScan(scan); else if (isNew) setTimeout(() => f('amount').focus(), 60);

  const actions = [];
  if (!isNew) {
    actions.push({ label: '🗑️', cls: 'danger', onClick: async () => {
      if (!(await confirmBox('Supprimer cette dépense (et la photo du ticket) ?'))) return false;
      await api('DELETE', `/expenses/${exp.id}`);
    } });
  }
  actions.push({ label: 'Annuler', value: null });
  actions.push({ label: isNew ? 'Ajouter' : 'Enregistrer', cls: 'primary', onClick: async () => {
    const payload = {
      amount: f('amount').value, day: f('day').value, merchant: f('merchant').value, label: f('label').value,
      note: f('note').value, method: f('method').value, category: cat, payer_member_id: payer, receipt, ocr_text: ocrText || null,
    };
    try {
      if (isNew) await api('POST', '/expenses', payload); else await api('PUT', `/expenses/${exp.id}`, payload);
    } catch (e) { toast(e.message, true); return false; }
  } });
  const ok = await modal({ title: isNew ? (scan ? '📷 Ticket scanné' : '💳 Nouvelle dépense') : '💳 Dépense', body, actions });
  if (ok) { if (isNew) toast('💳 Dépense ajoutée'); await load(); draw(); }
}

async function scan() {
  const file = await pickPhoto(true);
  if (!file) return;
  editExpense({}, prepareImage(file).then((blob) => upload(blob, true)));
}

// ------------------------------------------------------------------ saisie rapide (une ligne = une dépense)
function quickItems(text) {
  return text.split(/\n+/).map((l) => l.trim()).filter(Boolean).map((line) => {
    const p = parseLine(line);
    return { line, ...p, category: (p.merchant && categoryFor(p.merchant, p.label)) || p.category, day: p.date || todayKey() };
  });
}
const previewChip = (p) => (p.amount == null
  ? `<span class="ex-q-warn">⚠️ montant ?</span> ${esc(p.line)}`
  : `<b>${fmtEUR(p.amount)}</b> · ${esc(p.merchant || p.label || '?')}${p.label && p.merchant ? ` <span class="muted">(${esc(p.label)})</span>` : ''}
     · ${esc(p.day === todayKey() ? 'aujourd\'hui' : fmtShort(p.day))} · ${p.category ? `${CAT.get(p.category).icon} ${esc(CAT.get(p.category).label)}` : '<span class="muted">sans catégorie</span>'}`);

async function addQuick(text, input) {
  const items = quickItems(text);
  if (!items.length) return;
  const bad = items.filter((i) => i.amount == null || !(i.merchant || i.label));
  if (bad.length) { toast(`Ligne incomplète : « ${bad[0].line} » (montant et commerçant)`, true); return; }
  const payload = items.map((i) => ({ amount: i.amount, day: i.day, merchant: i.merchant, label: i.label, category: i.category, payer_member_id: state.me.member_id || null }));
  await guard(() => api('POST', '/expenses/batch', { items: payload }));
  if (input) input.value = '';
  toast(items.length > 1 ? `💳 ${items.length} dépenses ajoutées (${fmtEUR(items.reduce((s, i) => s + i.amount, 0))})` : `💳 ${fmtEUR(items[0].amount)} · ${items[0].merchant || items[0].label}`);
  await load(); draw();
}

// ------------------------------------------------------------------ pointage
let undoTimer = null;
function undoBar(text, undo) {
  document.querySelector('.ex-undo')?.remove();
  clearTimeout(undoTimer);
  const bar = el(`<div class="ex-undo"><span>${text}</span><button class="btn small">↩︎ Annuler</button></div>`);
  bar.querySelector('button').onclick = async () => { bar.remove(); await undo(); };
  document.body.appendChild(bar);
  undoTimer = setTimeout(() => bar.remove(), 6000);
}
async function setChecked(ids, checked) {
  await guard(() => api('POST', '/expenses/check', { ids, checked }));
  await load(); draw();
  undoBar(checked ? `✅ ${ids.length > 1 ? `${ids.length} dépenses pointées` : 'Pointée'}` : `↩︎ ${ids.length > 1 ? `${ids.length} dépenses remises` : 'Remise'} à pointer`,
    async () => { await api('POST', '/expenses/check', { ids, checked: !checked }); await load(); draw(); });
}

// ------------------------------------------------------------------ page
function filtered() {
  const q = S.q.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  return S.data.items.filter((e) => {
    if (S.tab === 'open' ? e.checked_at : !e.checked_at) return false;
    if (S.payer === 'commun' ? e.payer_member_id != null : (S.payer != null && e.payer_member_id !== S.payer)) return false;
    if (S.cat && e.category !== S.cat) return false;
    if (S.tab === 'done' && S.month && e.day.slice(0, 7) !== S.month) return false;
    if (q) {
      const hay = `${e.merchant || ''} ${e.label || ''} ${e.note || ''} ${String(e.amount).replace('.', ',')}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function draw() {
  const v = VIEW; const d = S.data;
  if (!v || !d) return;
  const open = d.items.filter((e) => !e.checked_at);
  const list = filtered();
  const months = [...new Set(d.items.filter((e) => e.checked_at).map((e) => e.day.slice(0, 7)))].sort().reverse();
  const thisMonth = todayKey().slice(0, 7);
  const monthTotal = sum(d.items.filter((e) => e.day.slice(0, 7) === thisMonth));
  const byPayer = parents().map((m) => ({ m, v: sum(open.filter((e) => e.payer_member_id === m.id)) })).filter((x) => x.v);
  const commun = sum(open.filter((e) => e.payer_member_id == null));

  v.innerHTML = `
    <div class="page-head">
      <div><h1>💳 Dépenses</h1><div class="muted small">Tickets de CB et de caisse · ${esc(monthLabel(thisMonth))} : <b>${fmtEUR(monthTotal)}</b></div></div>
      <div class="actions"><button class="btn" data-new>✏️ Détaillée</button><button class="btn primary" data-scan>📷 Scanner un ticket</button></div>
    </div>

    <section class="card ex-quick">
      <div class="row ex-q-row">
        <input type="text" class="ex-q" placeholder="12,50 Carrefour hier · 8,90 pharmacie · Kiabi 39,99 : pantalon Eline" enterkeyhint="done" autocomplete="off">
        <button class="btn primary" data-qadd disabled>＋</button>
      </div>
      <div class="ex-q-preview small"></div>
      <details class="small ex-multi"><summary>Plusieurs tickets d'un coup (une ligne par ticket)</summary>
        <textarea rows="5" placeholder="12,50 Carrefour hier&#10;45 Total - plein gazole 18/11&#10;Boulangerie 4,20"></textarea>
        <div class="ex-m-preview"></div>
        <div class="row"><span class="spacer"></span><button class="btn small primary" data-madd disabled>Ajouter</button></div>
      </details>
    </section>

    <div class="ex-tabs">
      <button class="${S.tab === 'open' ? 'on' : ''}" data-tab="open">⏳ À pointer <b>${open.length}</b><span>${fmtEUR(sum(open))}</span></button>
      <button class="${S.tab === 'done' ? 'on' : ''}" data-tab="done">✅ Pointées</button>
    </div>
    ${S.tab === 'open' && (byPayer.length || commun) ? `<div class="ex-payers small">${byPayer.map(({ m, v: val }) => `<span>${esc(m.avatar)} ${esc(m.name)} <b>${fmtEUR(val)}</b></span>`).join('')}${commun ? `<span>👪 Commun <b>${fmtEUR(commun)}</b></span>` : ''}</div>` : ''}

    <div class="row ex-filters">
      <input type="search" class="ex-search" placeholder="🔍 Rechercher" value="${esc(S.q)}">
      ${S.tab === 'done' ? `<select class="ex-month"><option value="">Tous les mois</option>${months.map((m) => `<option value="${m}" ${S.month === m ? 'selected' : ''}>${esc(monthLabel(m))}</option>`).join('')}</select>` : ''}
      <select class="ex-cat"><option value="">Toutes catégories</option>${CATEGORIES.map((c) => `<option value="${c.id}" ${S.cat === c.id ? 'selected' : ''}>${c.icon} ${esc(c.label)}</option>`).join('')}</select>
      <div class="chips">${parents().map((m) => `<button class="chip ${S.payer === m.id ? 'on' : ''}" data-fp="${m.id}" style="--c:${m.color}"><span class="av">${esc(m.avatar)}</span>${esc(m.name)}</button>`).join('')}
        <button class="chip ${S.payer === 'commun' ? 'on' : ''}" data-fp="commun">👪</button></div>
    </div>

    ${list.length ? `<div class="row ex-bulk small">
      <span>${list.length} dépense${list.length > 1 ? 's' : ''} · <b>${fmtEUR(sum(list))}</b></span><span class="spacer"></span>
      ${S.tab === 'open' ? `<button class="btn small" data-multi>${S.multi ? 'Terminer' : '☑️ Sélection'}</button>
        <button class="btn small" data-all>✅ Tout pointer</button>` : ''}
      <a class="btn small ghost" href="/api/expenses/export.csv?status=${S.tab}" download>⬇️ CSV</a>
    </div>` : ''}

    <div class="ex-list card">${list.length ? groupByDay(list) : `<div class="empty"><span class="big">${S.tab === 'open' ? '🎉' : '🗂️'}</span>${
      S.tab === 'open' ? (open.length ? 'Aucune dépense avec ces filtres.' : 'Rien à pointer.<br>Scanne un ticket ou tape « 12,50 Carrefour ».') : 'Aucune dépense pointée pour l\'instant.'}</div>`}</div>
    ${S.multi && S.tab === 'open' ? '<div class="ex-multibar"><span class="ex-sel-txt">0 sélectionnée</span><button class="btn primary small" data-check-sel disabled>✅ Pointer</button></div>' : ''}`;

  bind(v, list);
}

function groupByDay(list) {
  const days = new Map();
  for (const e of list) { if (!days.has(e.day)) days.set(e.day, []); days.get(e.day).push(e); }
  return [...days].map(([day, items]) => `<div class="ex-day"><span>${esc(fmtDayLong(day))}</span><span>${items.length > 1 ? fmtEUR(sum(items)) : ''}</span></div>
    ${items.map((e) => {
      const c = CAT.get(e.category);
      const m = state.memberMap.get(e.payer_member_id);
      return `<div class="ex-row ${e.checked_at ? 'done' : ''}" data-id="${e.id}">
        ${S.multi && !e.checked_at ? `<label class="ex-sel"><input type="checkbox" data-sel="${e.id}"></label>`
          : `<button class="ex-check" data-check="${e.id}" title="${e.checked_at ? 'Remettre à pointer' : 'Pointer'}">${e.checked_at ? '✓' : ''}</button>`}
        <span class="ex-cat-ico" title="${esc(c ? c.label : 'Sans catégorie')}">${c ? c.icon : '❔'}</span>
        <div class="ex-main"><b>${esc(e.merchant || e.label || '')}</b>
          <div class="small muted">${[e.merchant && e.label ? esc(e.label) : '', e.method !== 'cb' ? esc((METHODS.find((x) => x[0] === e.method) || [])[1] || '') : '', e.receipt ? '📎' : '', e.note ? '📝' : ''].filter(Boolean).join(' · ')}</div></div>
        <span class="ex-who" title="${m ? esc(m.name) : 'Commun'}">${m ? esc(m.avatar) : '👪'}</span>
        <b class="ex-amt">${fmtEUR(e.amount)}</b>
      </div>`;
    }).join('')}`).join('');
}

function bind(v, list) {
  v.querySelectorAll('[data-scan]').forEach((b) => { b.onclick = scan; });
  v.querySelector('[data-new]').onclick = () => editExpense({});
  // saisie rapide
  const q = v.querySelector('.ex-q'); const qp = v.querySelector('.ex-q-preview'); const qa = v.querySelector('[data-qadd]');
  const upd = () => { const it = q.value.trim() ? quickItems(q.value)[0] : null; qp.innerHTML = it ? previewChip(it) : ''; qa.disabled = !it || it.amount == null; };
  q.oninput = upd;
  q.onkeydown = (e) => { if (e.key === 'Enter' && !qa.disabled) addQuick(q.value, q); };
  qa.onclick = () => addQuick(q.value, q);
  const ta = v.querySelector('.ex-multi textarea'); const mp = v.querySelector('.ex-m-preview'); const ma = v.querySelector('[data-madd]');
  ta.oninput = () => {
    const items = quickItems(ta.value);
    mp.innerHTML = items.map((i) => `<div class="ex-m-line">${previewChip(i)}</div>`).join('');
    const ok = items.length && items.every((i) => i.amount != null && (i.merchant || i.label));
    ma.disabled = !ok;
    ma.textContent = items.length > 1 ? `Ajouter ${items.length} dépenses (${fmtEUR(items.reduce((s, i) => s + (i.amount || 0), 0))})` : 'Ajouter';
  };
  ma.onclick = () => addQuick(ta.value, ta);
  // onglets et filtres
  v.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = async () => { S.tab = b.dataset.tab; S.multi = false; await load(); draw(); }; });
  const search = v.querySelector('.ex-search');
  search.oninput = () => { S.q = search.value; const pos = search.selectionStart; draw(); const s2 = VIEW.querySelector('.ex-search'); s2.focus(); s2.setSelectionRange(pos, pos); };
  v.querySelector('.ex-cat').onchange = (e) => { S.cat = e.target.value || null; draw(); };
  v.querySelector('.ex-month')?.addEventListener('change', (e) => { S.month = e.target.value || null; draw(); });
  v.querySelectorAll('[data-fp]').forEach((b) => {
    b.onclick = () => { const val = b.dataset.fp === 'commun' ? 'commun' : Number(b.dataset.fp); S.payer = S.payer === val ? null : val; draw(); };
  });
  // lignes
  v.querySelectorAll('.ex-row').forEach((r) => {
    r.onclick = (e) => {
      if (e.target.closest('[data-check], .ex-sel')) return;
      const exp = S.data.items.find((x) => x.id === Number(r.dataset.id));
      if (exp) editExpense(exp);
    };
  });
  v.querySelectorAll('[data-check]').forEach((b) => {
    b.onclick = () => {
      const exp = S.data.items.find((x) => x.id === Number(b.dataset.check));
      b.closest('.ex-row').classList.add('leaving');
      setTimeout(() => setChecked([exp.id], !exp.checked_at), 180);
    };
  });
  v.querySelector('[data-all]')?.addEventListener('click', async () => {
    if (!(await confirmBox(`Pointer les ${list.length} dépenses affichées (${fmtEUR(sum(list))}) ?`, '✅ Tout pointer'))) return;
    setChecked(list.map((e) => e.id), true);
  });
  v.querySelector('[data-multi]')?.addEventListener('click', () => { S.multi = !S.multi; draw(); });
  const selBtn = v.querySelector('[data-check-sel]');
  if (selBtn) {
    const sel = () => [...v.querySelectorAll('[data-sel]:checked')].map((i) => Number(i.dataset.sel));
    v.querySelectorAll('[data-sel]').forEach((i) => {
      i.onchange = () => {
        const ids = sel(); const tot = sum(S.data.items.filter((e) => ids.includes(e.id)));
        v.querySelector('.ex-sel-txt').innerHTML = `${ids.length} sélectionnée${ids.length > 1 ? 's' : ''} · <b>${fmtEUR(tot)}</b>`;
        selBtn.disabled = !ids.length;
      };
    });
    selBtn.onclick = () => { const ids = sel(); S.multi = false; setChecked(ids, true); };
  }
}

export default async function expenses(view) {
  VIEW = view;
  await load();
  draw();
  const qs = new URLSearchParams(location.hash.split('?')[1] || '');
  if (qs.get('scan') === '1') { history.replaceState(null, '', '#/depenses'); view.querySelector('[data-scan]')?.focus(); }
  let es = null;
  try {
    es = new EventSource('/api/health/events');
    es.addEventListener('change', async (e) => {
      const d = JSON.parse(e.data || '{}');
      if (d.kind === 'expenses' && d.by !== state.me.email && !document.querySelector('.modal-back')) { await load(); draw(); }
    });
  } catch { /* pas de temps réel */ }
  return () => { VIEW = null; es && es.close(); document.querySelector('.ex-undo')?.remove(); };
}
