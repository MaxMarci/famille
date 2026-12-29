// 🏦 Comptes — tableau de bord des fichiers Google Drive (lecture seule) : mois, livrets, bilans
import { api, el, esc, modal, toast, guard, confirmBox } from '../core.js';

const eur = (n, d = 2) => `${(Math.abs(n) < 0.005 ? 0 : n).toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d })} €`;
const norm = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const monthName = (k, year = 'numeric') => cap(new Date(Number(k.slice(0, 4)), Number(k.slice(5)) - 1, 1).toLocaleDateString('fr-FR', { month: 'long', ...(year ? { year } : {}) }));
const monthShort = (k) => cap(new Date(Number(k.slice(0, 4)), Number(k.slice(5)) - 1, 1).toLocaleDateString('fr-FR', { month: 'short', year: '2-digit' }));
const day = (d) => (d ? `${d.slice(8)}/${d.slice(5, 7)}` : '–');
const ICONS = [[/aliment/, '🥕'], [/restaurant/, '🍽️'], [/hygiene|maison/, '🧽'], [/carburant|essence/, '⛽'], [/sante|mutuelle/, '💊'], [/noel/, '🎄'],
  [/esthet|coiff/, '💅'], [/insignis/, '🎫'], [/psy/, '🧠'], [/enfant|eline|selene|nounou|culottes/, '🧒'], [/argent de poche/, '👛'], [/copains|we /, '🥳'],
  [/vacance|voyage|algarve/, '🏖️'], [/anniv/, '🎂'], [/mariage|noce|10 ans/, '💍'], [/voiture|revision|pneu|controle/, '🚗'], [/veto|olaf/, '🐾'], [/vetement/, '👕'],
  [/^eau/, '💧'], [/gaz|engie/, '🔥'], [/jardin/, '🌱'], [/rentree|ecole/, '🎒']];
const icon = (l) => ICONS.find(([r]) => r.test(norm(l)))?.[1] || '🏷️';

/** Jauge « ce qu'il reste » : pleine au début du mois, elle se vide, puis passe en dépassement. */
function gauge(l, clickable) {
  const planned = l.planned || 0; const spent = l.actual || 0;
  const left = Math.round((planned - spent) * 100) / 100;
  const pct = planned > 0 ? Math.max(0, Math.min(100, (left / planned) * 100)) : 0;
  const state = left < 0 ? 'over' : planned > 0 && pct <= 20 && left > 0 ? 'low' : left === 0 ? 'zero' : 'ok';
  const text = left < 0 ? `⚠️ Dépassé de ${eur(-left)}` : left === 0 ? 'Tout est utilisé' : `Reste ${eur(left)}`;
  const tag = clickable ? 'button' : 'div';
  return `<${tag} class="bu-gauge ${state}" ${clickable ? `type="button" data-cat="${esc(l.label)}"` : ''}>
    <span class="bu-g-top"><span class="bu-ico" aria-hidden="true">${icon(l.label)}</span><b>${esc(l.label)}</b><span class="bu-left">${text}</span></span>
    <span class="bu-track" aria-hidden="true"><i style="width:${pct}%"></i></span>
    <span class="bu-sub">${eur(spent)} dépensés sur ${eur(planned)}</span></${tag}>`;
}
const used = (l) => l.planned || l.actual;

export default async function budget(view) {
  let tab = new URLSearchParams(location.hash.split('?')[1] || '').get('t') || 'mois';
  if (!['mois', 'livrets', 'bilans'].includes(tab)) tab = 'mois';
  view.innerHTML = `<div class="page-head"><h1>🏦 Comptes</h1><div class="actions"><button class="btn small" data-sync>🔄 Actualiser</button><button class="icon-btn" data-setup aria-label="Connexion à Google Drive">⚙️</button></div></div>
    <nav class="bu-tabs" aria-label="Comptes"><a href="#/comptes" data-t="mois">Le mois</a><a href="#/comptes?t=livrets" data-t="livrets">Livrets</a><a href="#/comptes?t=bilans" data-t="bilans">Bilans</a></nav>
    <div id="bu"></div>`;
  view.querySelectorAll('.bu-tabs a').forEach((a) => { if (a.dataset.t === tab) { a.classList.add('on'); a.setAttribute('aria-current', 'page'); } });
  const box = view.querySelector('#bu');
  let status = null;

  const show = async (m) => {
    const d = await api('GET', `/budget${m ? `?m=${m}` : ''}`);
    status = d.status;
    view.querySelector('[data-sync]').classList.toggle('hidden', !status.configured);
    if (!status.configured || !status.files.length) { box.innerHTML = ''; box.append(setup(status, () => show())); return; }
    box.innerHTML = status.errors.length ? `<div class="banner bu-alert" role="alert"><span class="emo">⚠️</span><div><b>Dernière lecture incomplète</b><div class="small">${status.errors.map(esc).join('<br>')}</div></div></div>` : '';
    const page = el('<div></div>');
    box.append(page);
    if (tab === 'mois') month(page, d, show);
    else if (tab === 'livrets') await savings(page);
    else await reports(page);
  };
  view.querySelector('[data-sync]').onclick = async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try {
      const r = await api('POST', '/budget/sync');
      toast(r.errors.length ? r.errors[0] : r.changed ? 'Comptes mis à jour ✓' : 'Déjà à jour ✓', !!r.errors.length);
      await show();
    } catch (err) { toast(err.message, true); } finally { b.disabled = false; }
  };
  view.querySelector('[data-setup]').onclick = () => {
    const body = setup(status, () => { body.closest('.modal-back')?.querySelector('[data-close]')?.click(); show(); });
    modal({ title: 'Connexion à Google Drive', body, actions: [] });
  };
  await show();
}

// ---------------------------------------------------------------- le mois
function month(page, d, show) {
  const m = d.month;
  if (!m) { page.innerHTML = '<div class="empty"><span class="big">📄</span>Aucun mois trouvé dans « Compte joint » pour l\'instant.</div>'; return; }
  const i = d.months.indexOf(m.key);
  const lines = m.variable.lines.filter(used);
  const left = Math.round((m.variable.planned - m.variable.actual) * 100) / 100;
  const pending = m.fixed.lines.filter((l) => l.actual == null && l.planned > 0);
  const toPay = pending.reduce((a, l) => a + l.planned, 0);
  const over = lines.filter((l) => (l.actual || 0) > (l.planned || 0) + 0.004).length;
  const block = (title, s, note = '') => {
    const ls = s.lines.filter(used);
    return ls.length ? `<details class="card bu-block"><summary><b>${title}</b><span>${eur(s.actual)} <small class="muted">sur ${eur(s.planned)} prévus</small></span></summary>${note}
      <table class="bu-table"><thead><tr><th>Ligne</th><th>Prévu</th><th>Réel</th></tr></thead><tbody>${ls.map((l) => `<tr><td>${esc(l.label)}</td><td>${l.planned == null ? '–' : eur(l.planned)}</td><td>${l.actual == null ? '<span class="muted">à venir</span>' : eur(l.actual)}</td></tr>`).join('')}</tbody></table></details>` : '';
  };
  page.innerHTML = `
    <div class="bu-nav"><button class="icon-btn" data-go="${d.months[i - 1] || ''}" ${i > 0 ? '' : 'disabled'} aria-label="Mois précédent">◀</button>
      <select aria-label="Mois affiché">${[...d.months].reverse().map((k) => `<option value="${k}" ${k === m.key ? 'selected' : ''}>${monthName(k)}</option>`).join('')}</select>
      <button class="icon-btn" data-go="${d.months[i + 1] || ''}" ${i < d.months.length - 1 ? '' : 'disabled'} aria-label="Mois suivant">▶</button></div>
    <section class="card bu-hero"><div class="muted">${left < 0 ? 'Budget du mois dépassé de' : m.key === d.current ? 'Reste à dépenser ce mois-ci' : 'Budget non dépensé'}</div>
      <div class="bu-big ${left < 0 ? 'neg' : ''}">${eur(Math.abs(left))}</div>
      <div class="muted small">${eur(m.variable.actual)} dépensés sur ${eur(m.variable.planned)}${over ? ` · ${over} ligne${over > 1 ? 's' : ''} dépassée${over > 1 ? 's' : ''}` : ''}</div></section>
    <div class="bu-tiles">
      <div class="card"><span class="muted small">Solde du mois</span><b class="${m.left.actual < 0 ? 'neg' : ''}">${m.left.actual == null ? '–' : eur(m.left.actual)}</b><span class="muted small">prévu : ${m.left.planned == null ? '–' : eur(m.left.planned)}</span></div>
      <div class="card"><span class="muted small">Charges à venir</span><b>${eur(toPay)}</b><span class="muted small">${pending.length ? esc(pending.map((l) => l.label).join(', ')) : 'tout est passé'}</span></div>
      <div class="card"><span class="muted small">Sur le compte</span><b>${m.bank == null ? '–' : eur(m.bank)}</b><span class="muted small">montant noté dans le fichier</span></div>
    </div>
    ${m.warnings.length ? `<details class="card bu-block bu-check"><summary><b>⚠️ ${m.warnings.length} point${m.warnings.length > 1 ? 's' : ''} à vérifier dans le fichier</b></summary><ul>${m.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
    <h2 class="bu-h2">Budget par ligne</h2>
    <div class="bu-gauges">${lines.map((l) => gauge(l, true)).join('')}</div>
    <h2 class="bu-h2">Le reste du budget</h2>
    ${block('Ressources', m.resources)}${block('Dépenses fixes', m.fixed)}${block('Crédits et dettes', m.debts)}${block('Épargne', m.savings)}`;
  page.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => guard(() => show(b.dataset.go)); });
  page.querySelector('select').onchange = (e) => guard(() => show(e.target.value));
  page.querySelectorAll('[data-cat]').forEach((b) => {
    b.onclick = () => {
      const l = lines.find((x) => x.label === b.dataset.cat);
      const tx = m.tx.filter((t) => t.amount && norm(t.category) === norm(l.label)).sort((a, c) => (c.day || '').localeCompare(a.day || ''));
      modal({ title: `${l.label} · ${monthName(m.key)}`, body: `${gauge(l, false)}
        ${tx.length ? `<table class="bu-table"><thead><tr><th>Date</th><th>Désignation</th><th>Montant</th></tr></thead><tbody>${tx.map((t) => `<tr><td>${day(t.day)}</td><td>${esc(t.label || '–')}</td><td>${eur(t.amount)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Aucune dépense notée</div>'}`, actions: [] });
    };
  });
}

// ---------------------------------------------------------------- livrets
function spark(moves) {
  const v = moves.map((x) => x.balance).filter((x) => x != null);
  if (v.length < 3) return '';
  const lo = Math.min(0, ...v); const hi = Math.max(...v, lo + 1);
  const pt = v.map((x, i) => [4 + (i / (v.length - 1)) * 192, 40 - ((x - lo) / (hi - lo)) * 34]);
  const [x, y] = pt.at(-1);
  return `<svg class="bu-spark" viewBox="0 0 200 46" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pt.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ')}"/><line x1="${x}" x2="${x}" y1="${y}" y2="${y}"/></svg>`;
}
async function savings(page, year) {
  const { years, savings: s } = await api('GET', `/budget/savings${year ? `?y=${year}` : ''}`);
  if (!s) { page.innerHTML = '<div class="empty"><span class="big">🐷</span>Le fichier « Suivi Livrets » n\'est pas encore partagé.</div>'; return; }
  page.innerHTML = `
    ${years.length > 1 ? `<div class="chips bu-years">${[...years].reverse().map((y) => `<button class="chip ${y === s.year ? 'on' : ''}" aria-pressed="${y === s.year}" data-y="${y}">${y}</button>`).join('')}</div>` : ''}
    <section class="card bu-hero"><div class="muted">Total des livrets · ${s.year}</div><div class="bu-big">${eur(s.total)}</div>${s.started ? '' : '<div class="muted small">Le fichier de cette année n\'est pas encore rempli.</div>'}</section>
    <div class="grid grid-2">${s.accounts.map((a, i) => `<section class="card bu-acc"><div class="bu-acc-top"><div><b>${esc(a.label)}</b><div class="muted small">${esc(a.book)}</div></div><b class="bu-acc-sum">${eur(a.balance)}</b></div>
      ${spark(a.moves)}
      <div class="bu-moves">${a.moves.filter((x) => x.amount).slice(-3).reverse().map((x) => `<div><span class="muted">${day(x.day)}</span><span>${esc(x.label)}</span><b>${x.amount > 0 ? '+' : ''}${eur(x.amount)}</b></div>`).join('')}</div>
      <button class="btn small" data-acc="${i}">Tous les mouvements</button>
      ${a.envelopes.length ? `<details><summary>Enveloppes de l'année</summary><div class="bu-gauges one">${a.envelopes.map((e) => gauge(e, false)).join('')}</div></details>` : ''}</section>`).join('')}</div>`;
  page.querySelectorAll('[data-y]').forEach((b) => { b.onclick = () => guard(() => savings(page, b.dataset.y)); });
  page.querySelectorAll('[data-acc]').forEach((b) => {
    b.onclick = () => {
      const a = s.accounts[b.dataset.acc];
      modal({ title: `${a.label} · ${s.year}`, body: `<table class="bu-table"><thead><tr><th>Date</th><th>Objet</th><th>Mouvement</th><th>Solde</th></tr></thead><tbody>${[...a.moves].reverse().map((x) => `<tr><td>${day(x.day)}</td><td>${esc(x.label)}</td><td>${x.amount == null ? '' : `${x.amount > 0 ? '+' : ''}${eur(x.amount)}`}</td><td>${x.balance == null ? '' : eur(x.balance)}</td></tr>`).join('')}</tbody></table>`, actions: [] });
    };
  });
}

// ---------------------------------------------------------------- bilans
const PERIODS = { month: 'Le mois en cours', last3: 'Les 3 derniers mois', last6: 'Les 6 derniers mois', last12: 'Les 12 derniers mois', year: 'Depuis janvier', custom: 'Mois au choix' };
const SECTIONS = { variable: 'Dépenses variables', fixed: 'Dépenses fixes', debts: 'Crédits et dettes', spending: 'Toutes les dépenses', savings: 'Épargne', resources: 'Ressources' };
const PARTS = { spending: ['variable', 'fixed', 'debts'] };
const GROUPS = { category: 'Par ligne de budget', month: 'Par mois', merchant: 'Par commerçant' };
const TOP = 10;

function reportCard(r) {
  const x = r.result;
  if (!x || !x.months.length) return '<div class="empty">Aucun mois disponible sur cette période</div>';
  const showPlan = r.group !== 'merchant';
  const max = Math.max(1, ...x.rows.map((w) => Math.max(w.actual, showPlan ? w.planned : 0)));
  const delta = (now, before) => { const n = Math.round((now - before) * 100) / 100; return n === 0 ? 'stable' : `${n > 0 ? '▲ +' : '▼ −'}${eur(Math.abs(n))}`; };
  const row = (w) => `<div class="bu-bar"><div class="bu-bar-top"><span>${esc(r.group === 'month' ? monthShort(w.key) : w.label)}</span><b>${eur(w.actual)}</b></div>
    <div class="bu-bar-track" aria-hidden="true"><i style="width:${Math.max(0, (w.actual / max) * 100)}%"></i>${showPlan && w.planned > 0 ? `<u style="left:${(w.planned / max) * 100}%"></u>` : ''}</div>
    <div class="bu-sub">${[showPlan ? `prévu ${eur(w.planned)}` : `${w.count} achat${w.count > 1 ? 's' : ''}`, w.previous == null ? '' : `${delta(w.actual, w.previous)} par rapport à avant`].filter(Boolean).join(' · ')}</div></div>`;
  const n = x.months.length;
  const main = r.group === 'month' ? x.rows : x.rows.slice(0, TOP);
  const rest = r.group === 'month' ? [] : x.rows.slice(TOP);
  return `<div class="bu-r-sum"><b>${eur(x.total)}</b><span class="muted small">${n > 1 ? `soit ${eur(x.total / n)} par mois` : ''}${x.planned ? `${n > 1 ? ' · ' : ''}prévu ${eur(x.planned)}` : ''}</span></div>
    ${x.previous ? `<div class="small bu-r-prev">${delta(x.total, x.previous.total)} par rapport à ${x.previous.months.length > 1 ? `${monthShort(x.previous.months[0])} – ${monthShort(x.previous.months.at(-1))}` : monthName(x.previous.months[0])} (${eur(x.previous.total)})</div>` : r.compare ? '<div class="small muted">Pas de comparaison : les mois précédents ne sont pas tous disponibles.</div>' : ''}
    ${x.missing ? `<div class="small muted">${x.missing} mois de cette période absent${x.missing > 1 ? 's' : ''} des fichiers.</div>` : ''}
    <div class="bu-bars">${main.map(row).join('') || '<div class="empty">Rien sur cette période</div>'}</div>
    ${rest.length ? `<details><summary>Voir les ${rest.length} autres (${eur(rest.reduce((a, w) => a + w.actual, 0))})</summary><div class="bu-bars">${rest.map(row).join('')}</div></details>` : ''}
    ${showPlan && x.rows.some((w) => w.planned > 0) ? '<div class="bu-key small muted"><u></u> montant prévu</div>' : ''}`;
}
async function reports(page) {
  const d = await api('GET', '/budget/reports');
  page.innerHTML = '<div class="bu-r-new"><button class="btn primary" data-new>＋ Nouveau bilan</button></div><div class="grid grid-2" data-list></div>';
  const list = page.querySelector('[data-list]');
  const edit = (r) => editReport(r, d, () => reports(page));
  page.querySelector('[data-new]').onclick = () => edit(null);
  if (!d.reports.length) list.innerHTML = '<div class="empty"><span class="big">📊</span>Aucun bilan : créez le premier.</div>';
  for (const r of d.reports) {
    const what = r.categories.length ? r.categories.map((c) => labelOf(d, r.section, c)).join(', ') : SECTIONS[r.section];
    const when = r.period === 'custom' ? `${monthShort(r.from)} – ${monthShort(r.to)}` : PERIODS[r.period];
    const card = el(`<section class="card bu-report"><header><div><h2>${esc(r.title)}</h2><div class="muted small">${esc(what)} · ${esc(when)}</div></div><button class="icon-btn" aria-label="Modifier le bilan ${esc(r.title)}">✏️</button></header>${reportCard(r)}</section>`);
    card.querySelector('.icon-btn').onclick = () => edit(r);
    list.append(card);
  }
}
const catsOf = (d, section) => {
  const seen = new Map();
  for (const s of PARTS[section] || [section]) for (const c of d.categories[s]) if (!seen.has(c.key)) seen.set(c.key, c);
  return [...seen.values()];
};
const labelOf = (d, section, key) => catsOf(d, section).find((c) => c.key === key)?.label || cap(key);

function editReport(r, d, done) {
  const cur = r || { title: '', period: 'last3', section: 'variable', group: 'category', categories: [], compare: false };
  const picked = new Set(cur.categories);
  const opts = (o, v) => Object.entries(o).map(([k, l]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${l}</option>`).join('');
  const months = (v) => [...d.months].reverse().map((k) => `<option value="${k}" ${k === v ? 'selected' : ''}>${monthName(k)}</option>`).join('');
  const body = el(`<div class="stack">
    <label class="field">Nom du bilan<input type="text" name="title" maxlength="80" data-enter value="${esc(cur.title)}" placeholder="Ex. : Courses et essence"></label>
    <label class="field">Période<select name="period">${opts(PERIODS, cur.period)}</select></label>
    <div class="row bu-range"><label class="field">De<select name="from">${months(cur.from || d.months[0])}</select></label><label class="field">À<select name="to">${months(cur.to || d.months.at(-1))}</select></label></div>
    <label class="field">Quoi<select name="section">${opts(SECTIONS, cur.section)}</select></label>
    <div><div class="bu-lbl">Lignes à inclure <span class="muted small">(aucune cochée = toutes)</span></div><div class="chips" data-cats></div></div>
    <label class="field">Présentation<select name="group"></select></label>
    <label class="check"><input type="checkbox" name="compare" ${cur.compare ? 'checked' : ''}> Comparer avec la période précédente</label></div>`);
  const f = (n) => body.querySelector(`[name=${n}]`);
  const cats = body.querySelector('[data-cats]');
  const drawCats = () => {
    cats.innerHTML = '';
    for (const c of catsOf(d, f('section').value)) {
      const b = el(`<button type="button" class="chip ${picked.has(c.key) ? 'on' : ''}" aria-pressed="${picked.has(c.key)}">${esc(c.label)}</button>`);
      b.onclick = () => { if (picked.has(c.key)) picked.delete(c.key); else picked.add(c.key); b.setAttribute('aria-pressed', b.classList.toggle('on')); };
      cats.append(b);
    }
  };
  const drawGroups = () => {
    const v = f('group').value || cur.group;
    const allowed = Object.fromEntries(Object.entries(GROUPS).filter(([k]) => k !== 'merchant' || f('section').value === 'variable'));
    f('group').innerHTML = opts(allowed, allowed[v] ? v : 'category');
  };
  const range = () => body.querySelector('.bu-range').classList.toggle('hidden', f('period').value !== 'custom');
  f('period').onchange = range;
  f('section').onchange = () => { picked.clear(); drawCats(); drawGroups(); };
  drawCats(); drawGroups(); range();
  const actions = [{ label: 'Annuler', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: async () => {
    const def = { title: f('title').value, period: f('period').value, from: f('from').value, to: f('to').value, section: f('section').value, group: f('group').value, categories: [...picked], compare: f('compare').checked };
    await api(r ? 'PUT' : 'POST', `/budget/reports${r ? `/${r.id}` : ''}`, def);
    toast('Bilan enregistré ✓');
    await done();
  } }];
  if (r) actions.unshift({ label: 'Supprimer', cls: 'danger', onClick: async () => {
    if (!await confirmBox(`Supprimer le bilan « ${r.title} » ?`)) return false;
    await api('DELETE', `/budget/reports/${r.id}`);
    await done();
    return true;
  } });
  modal({ title: r ? 'Modifier le bilan' : 'Nouveau bilan', body, actions });
}

// ---------------------------------------------------------------- connexion
function setup(st, done) {
  const link = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;
  const node = el(`<div class="card bu-setup">${st.configured ? `
    <p>${st.files.length ? '✅ <b>Connecté en lecture seule</b>' : '🔑 <b>Clé enregistrée. Il reste à partager les fichiers.</b>'}</p>
    <p>Dans Google Drive, partagez « Compte joint » et « Suivi Livrets », 2026 et 2027, avec cette adresse, en <b>Lecteur</b> :</p>
    <div class="bu-mail"><code>${esc(st.email)}</code><button class="btn small" data-copy>Copier</button></div>
    ${st.files.length ? `<ul class="bu-files">${st.files.map((f) => `<li>${esc(f.name)} <span class="muted small">modifié le ${new Date(f.modified).toLocaleDateString('fr-FR')}</span></li>`).join('')}</ul>` : ''}
    ${st.errors.length ? `<p class="bu-err" role="alert">⚠️ ${st.errors.map(esc).join('<br>')}</p>` : ''}
    <div class="row"><button class="btn primary" data-check>J'ai partagé, vérifier</button><label class="btn small">Changer la clé<input type="file" accept=".json,application/json" hidden></label><button class="btn danger small" data-off>Déconnecter</button></div>` : `
    <h2>Relier vos fichiers de comptes</h2>
    <p class="muted">À faire une seule fois, plutôt sur un ordinateur. L'appli ne pourra que lire les fichiers partagés avec elle.</p>
    <ol><li>${link('https://console.cloud.google.com/apis/library/drive.googleapis.com', 'Activez l\'API Google Drive')} dans le projet Google Cloud de l'appli.</li>
      <li>${link('https://console.cloud.google.com/iam-admin/serviceaccounts', 'Créez un compte de service')} nommé « famille-comptes », sans lui donner de rôle.</li>
      <li>Ouvrez-le, puis <b>Clés → Ajouter une clé → Créer une clé → JSON</b>.</li><li>Importez ici le fichier téléchargé :</li></ol>
    <label class="btn primary">Importer la clé JSON<input type="file" accept=".json,application/json" hidden></label>
    <p class="muted small">La clé reste sur votre serveur. Supprimez ensuite le fichier téléchargé.</p>`}</div>`);
  node.querySelector('input[type=file]').onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    let key;
    try { key = JSON.parse(await file.text()); } catch { toast('Ce fichier n\'est pas une clé JSON', true); return; }
    await guard(() => api('PUT', '/budget/key', key));
    toast('Clé enregistrée ✓'); done();
  };
  node.querySelector('[data-copy]')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(st.email); toast('Adresse copiée ✓'); } catch { toast('Copie impossible : sélectionnez l\'adresse', true); }
  });
  node.querySelector('[data-check]')?.addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      const r = await api('POST', '/budget/sync');
      toast(r.errors[0] || (r.files ? `${r.files} fichier${r.files > 1 ? 's' : ''} trouvé${r.files > 1 ? 's' : ''} ✓` : 'Aucun fichier partagé trouvé pour l\'instant'), !r.files || !!r.errors.length);
      if (r.files) done();
    } catch (err) { toast(err.message, true); } finally { e.target.disabled = false; }
  });
  node.querySelector('[data-off]')?.addEventListener('click', async () => {
    if (!await confirmBox('Déconnecter Google Drive ? La clé et les données lues sont effacées de l\'appli, vos bilans et vos fichiers sont conservés.', 'Déconnecter')) return;
    await guard(() => api('DELETE', '/budget/key'));
    done();
  });
  return node;
}
