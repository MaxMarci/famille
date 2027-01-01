'use strict';
/*
 * Centre de notifications.
 *
 * Toutes les notifications de l'appli passent par send(type, …) :
 *   - réglages par compte : chaque type activable / désactivable (+ options), personnes suivies,
 *     heures calmes (avec exceptions), pause temporaire ;
 *   - notifications entre parents (« Marion a donné du Doliprane à Sélène ») : jamais envoyées à celui qui agit,
 *     regroupées quand il y a plusieurs changements rapprochés (liste de courses, menus) ;
 *   - historique par compte (envoyée, filtrée, heures calmes…) pour comprendre ce qui s'est passé.
 */
const express = require('express');
const { db, getSetting, setSetting } = require('./db');
const push = require('./push');

db.exec(`
CREATE TABLE IF NOT EXISTS notif_prefs (
  email TEXT NOT NULL,
  type TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  opts TEXT,
  PRIMARY KEY (email, type)
);
CREATE TABLE IF NOT EXISTS notif_users (
  email TEXT PRIMARY KEY,
  quiet_on INTEGER NOT NULL DEFAULT 1,
  quiet_start TEXT NOT NULL DEFAULT '22:30',
  quiet_end TEXT NOT NULL DEFAULT '06:30',
  quiet_allow_scheduled INTEGER NOT NULL DEFAULT 1,   -- les rappels programmés (routines, tâches, traitements) passent
  quiet_allow_health INTEGER NOT NULL DEFAULT 0,      -- les alertes santé (médicaments, température) passent
  pause_until TEXT,
  members TEXT                                         -- JSON [ids] des personnes suivies ; NULL = moi + les enfants
);
CREATE TABLE IF NOT EXISTS notif_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  type TEXT NOT NULL,
  title TEXT,
  body TEXT,
  url TEXT,
  status TEXT NOT NULL,          -- sent | quiet | paused | nodevice | failed | test
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS notif_history_email ON notif_history(email, id);
`);

// ---------------------------------------------------------------- catalogue
// cls : scheduled (rappel programmé), health (alerte santé), info (le reste) — pour les heures calmes
// scoped : concerne une personne → filtré par « personnes suivies »
const GROUPS = [
  { id: 'family', icon: '👪', label: 'Entre parents', desc: 'Quand l\'autre parent fait quelque chose dans l\'appli. Jamais envoyé à celui qui agit.' },
  { id: 'agenda', icon: '🗓️', label: 'Planning et tâches' },
  { id: 'health', icon: '🌡️', label: 'Santé' },
  { id: 'care', icon: '💊', label: 'Traitements' },
  { id: 'cycle', icon: '🌸', label: 'Cycle', desc: 'Uniquement sur le téléphone de la personne concernée.' },
  { id: 'activity', icon: '💪', label: 'Mon suivi' },
];
const TYPES = [
  // --- entre parents
  { id: 'fam_med', group: 'family', icon: '💊', label: 'Médicament donné', desc: '« 💊 Sélène a eu du Doliprane à 14:05 — prochaine prise dès 20:05 ». Évite les doubles prises.', def: true, cls: 'health', scoped: true },
  { id: 'fam_temp', group: 'family', icon: '🌡️', label: 'Température prise', desc: '« 🌡️ Marion a pris la température de Sélène : 38,6 °C ».', def: true, cls: 'health', scoped: true,
    opts: [{ key: 'min', label: 'Quand', choices: [['all', 'Toutes les mesures'], ['37.5', 'À partir de 37,5 °C'], ['38', 'Seulement la fièvre (≥ 38 °C)']], def: 'all' }] },
  { id: 'fam_care', group: 'family', icon: '✅', label: 'Traitement coché', desc: '« ✅ Ventoline de Sélène donnée par Marion (08:00) ».', def: false, cls: 'health', scoped: true },
  { id: 'fam_shopping', group: 'family', icon: '🛒', label: 'Liste de courses modifiée', desc: '« 🛒 Marion a ajouté 4 articles : lait, pâtes… ». Regroupé : une notification après une série de modifications.', def: true, cls: 'info',
    opts: [{ key: 'what', label: 'Prévenir pour', choices: [['add', 'Les ajouts'], ['all', 'Ajouts, suppressions et articles cochés']], def: 'add' }] },
  { id: 'fam_shopping_done', group: 'family', icon: '🧾', label: 'Courses terminées', desc: '« 🧾 Courses faites par Marion (15 articles) ».', def: true, cls: 'info' },
  { id: 'fam_task_new', group: 'family', icon: '📋', label: 'Nouvelle tâche', desc: 'Quand l\'autre parent ajoute une tâche.', def: true, cls: 'info',
    opts: [{ key: 'scope', label: 'Lesquelles', choices: [['mine', 'Celles qui me sont attribuées'], ['family', 'Les miennes, celles des enfants et de tout le monde'], ['all', 'Toutes']], def: 'mine' }] },
  { id: 'fam_task_done', group: 'family', icon: '🎉', label: 'Tâche terminée', desc: '« 🎉 Marion a terminé « Lessive des draps » ».', def: false, cls: 'info' },
  { id: 'fam_expense', group: 'family', icon: '💳', label: 'Dépense ajoutée', desc: '« 💳 Marion a ajouté 2 dépenses : Carrefour 45,30 €… ». Regroupé.', def: false, cls: 'info' },
  { id: 'fam_meals', group: 'family', icon: '🍽️', label: 'Menus modifiés', desc: '« 🍽️ Marion a modifié 3 repas de la semaine ». Regroupé.', def: false, cls: 'info' },
  { id: 'fam_message', group: 'family', icon: '💬', label: 'Message pour l\'écran', desc: 'Quand l\'autre parent publie un message sur la tablette.', def: true, cls: 'info' },
  // --- planning
  { id: 'routine', group: 'agenda', icon: '🔔', label: 'Rappels des routines', desc: 'Les routines avec « rappel » activé, à l\'heure ou X min avant.', def: true, cls: 'scheduled', scoped: true },
  { id: 'task_due', group: 'agenda', icon: '📋', label: 'Rappels des tâches', desc: 'Les tâches avec une heure d\'échéance et « rappel » activé.', def: true, cls: 'scheduled', scoped: true },
  { id: 'digest', group: 'agenda', icon: '☀️', label: 'Programme du matin', desc: 'Le récap de la journée (heure réglable pour toute la famille ci-dessous).', def: true, cls: 'scheduled' },
  // --- santé
  { id: 'next_dose', group: 'health', icon: '💊', label: 'Nouvelle prise possible', desc: '« Paracétamol à nouveau possible » une fois l\'intervalle minimum passé.', def: true, cls: 'health', scoped: true },
  { id: 'temp_reminder', group: 'health', icon: '🌡️', label: 'Reprendre la température', desc: 'Quelques heures après une mesure ≥ 38 °C (délai réglable dans Santé).', def: true, cls: 'health', scoped: true },
  // --- traitements
  { id: 'care_dose', group: 'care', icon: '💊', label: 'Prises de traitement', desc: 'À l\'heure de chaque prise, avec ✅ Pris / ⏰ Dans 15 min.', def: true, cls: 'scheduled', scoped: true },
  { id: 'care_stock', group: 'care', icon: '🏥', label: 'Stock et ordonnance', desc: 'Stock bientôt épuisé, ordonnance à renouveler.', def: true, cls: 'info', scoped: true },
  // --- cycle
  { id: 'cycle', group: 'cycle', icon: '🌸', label: 'Prévisions et retard', desc: '2 jours avant, et « Tes règles ont commencé ? ».', def: true, cls: 'info' },
  { id: 'cycle_checkin', group: 'cycle', icon: '📝', label: 'Bilan du soir', desc: 'Énergie, moral, sommeil… si le bilan est activé.', def: true, cls: 'scheduled' },
  // --- suivi
  { id: 'activity_remind', group: 'activity', icon: '🏁', label: 'Séance / conso du jour ?', desc: 'Le soir, seulement si rien n\'est noté.', def: true, cls: 'scheduled' },
  { id: 'outdoor_poll', group: 'activity', icon: '🌳', label: 'Sondage « temps dehors »', desc: 'Chaque jour, pour toute la famille, tant que tout n\'est pas noté. Heure réglable dans Mon suivi → ⚙️.', def: true, cls: 'scheduled' },
  { id: 'activity_goal', group: 'activity', icon: '🎉', label: 'Objectif de pas atteint', def: true, cls: 'info' },
  { id: 'activity_recap', group: 'activity', icon: '📊', label: 'Bilan de la semaine', desc: 'Le dimanche à 20 h.', def: true, cls: 'info' },
];
const TYPE = new Map(TYPES.map((t) => [t.id, t]));

const SAMPLES = {
  fam_med: { title: '💊 🧒 Sélène a eu Doliprane 2,4 ml', body: 'À 14:05, par Marion · prochaine prise dès 20:05' },
  fam_temp: { title: '🌡️ 🧒 Sélène : 38,6 °C', body: 'Mesurée par Marion à 18:20' },
  fam_care: { title: '✅ Ventoline de Sélène donnée', body: 'Par Marion · prise de 08:00' },
  fam_shopping: { title: '🛒 Marion a ajouté 3 articles', body: 'Lait, pâtes, pommes · 12 articles à acheter' },
  fam_shopping_done: { title: '🧾 Courses faites par Marion', body: '15 articles cochés' },
  fam_task_new: { title: '📋 Nouvelle tâche de Marion', body: 'Appeler le garage · pour toi · avant vendredi' },
  fam_task_done: { title: '🎉 Marion a terminé une tâche', body: '« Lessive des draps enfants »' },
  fam_expense: { title: '💳 Marion a ajouté 2 dépenses', body: 'Carrefour 45,30 € · Pharmacie 8,90 € — 54,20 €' },
  fam_meals: { title: '🍽️ Marion a modifié les menus', body: '3 repas : mardi soir, mercredi midi…' },
  fam_message: { title: '💬 Nouveau message sur l\'écran', body: '« Mamie vient samedi 🎉 » — Marion' },
  routine: { title: '🛁 19:15 · À la douche', body: 'C\'est l\'heure ! — Eline, Sélène' },
  task_due: { title: '📋 18:30 · Récupérer Eline au judo', body: 'Dans 15 min' },
  digest: { title: '☀️ Programme du jour (6)', body: '07:00 🥣 Petit-déjeuner\n18:00 📚 Devoirs' },
  next_dose: { title: '💊 🧒 Sélène — Paracétamol possible', body: 'Dernière prise à 14:05. Seulement si nécessaire.' },
  temp_reminder: { title: '🌡️ Reprendre la température de Sélène', body: 'Dernière mesure : 38,6 °C à 14:00.' },
  care_dose: { title: '💊 Levothyrox · 75 µg', body: 'Prise de 07:00 · à jeun' },
  care_stock: { title: '💊 Levothyrox : plus que 5 jours de traitement', body: 'Tâche « Pharmacie » ajoutée.' },
  cycle: { title: '🌸 Règles prévues dans 2 jours', body: 'Prévision indicative.' },
  cycle_checkin: { title: '📝 Ton bilan du jour', body: '20 secondes pour suivre tes tendances.' },
  activity_remind: { title: '💪 Séance et conso du jour ?', body: 'Un geste pour noter ta journée.' },
  outdoor_poll: { title: '🌳 Combien de temps dehors aujourd\'hui ?', body: 'À noter : Eline, Sélène' },
  activity_goal: { title: '🎉 Objectif atteint : 8 214 pas', body: 'Bravo !' },
  activity_recap: { title: '📊 Ta semaine', body: '👣 52 340 pas · 💪 3 séances / 3' },
};

// ---------------------------------------------------------------- réglages
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const nowIso = () => new Date().toISOString();
const users = () => db.prepare('SELECT * FROM users ORDER BY rowid').all();
const userByEmail = (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(email);
const members = () => db.prepare('SELECT * FROM members ORDER BY position, id').all();

function userSettings(email) {
  let u = db.prepare('SELECT * FROM notif_users WHERE email = ?').get(email);
  if (!u) {
    db.prepare('INSERT OR IGNORE INTO notif_users(email, quiet_allow_health) VALUES (?, ?)')
      .run(email, getSetting('health_quiet_night', true) ? 0 : 1);
    u = db.prepare('SELECT * FROM notif_users WHERE email = ?').get(email);
  }
  return { ...u, members: u.members ? JSON.parse(u.members) : null };
}
/** Personnes suivies : par défaut moi + les enfants (comme avant). */
function followed(email) {
  const s = userSettings(email);
  if (s.members) return new Set(s.members);
  const me = userByEmail(email);
  return new Set(members().filter((m) => m.role === 'enfant' || (me && m.id === me.member_id)).map((m) => m.id));
}
function pref(email, typeId) {
  const t = TYPE.get(typeId);
  const row = db.prepare('SELECT * FROM notif_prefs WHERE email = ? AND type = ?').get(email, typeId);
  let enabled = row ? !!row.enabled : t.def;
  // reprise de l'ancien réglage du module Santé
  if (!row && typeId === 'next_dose' && getSetting('health_notify_next_dose', true) === false) enabled = false;
  const opts = {};
  for (const o of t.opts || []) opts[o.key] = o.def;
  if (row && row.opts) Object.assign(opts, JSON.parse(row.opts));
  return { enabled, opts };
}
const toMin = (hm) => { const [h, m] = hm.split(':').map(Number); return h * 60 + m; };
function inQuiet(s, now) {
  if (!s.quiet_on) return false;
  const n = now.getHours() * 60 + now.getMinutes();
  const a = toMin(s.quiet_start); const b = toMin(s.quiet_end);
  return a > b ? (n >= a || n < b) : (n >= a && n < b);
}

// ---------------------------------------------------------------- envoi
const nameOf = (email) => {
  const u = userByEmail(email);
  const m = u && u.member_id && db.prepare('SELECT name FROM members WHERE id = ?').get(u.member_id);
  return m ? m.name : (email || '').split('@')[0];
};
const hasDevice = (email) => !!db.prepare('SELECT 1 FROM push_subscriptions WHERE email = ? LIMIT 1').get(email);

function log(email, type, payload, status) {
  db.prepare('INSERT INTO notif_history(email, type, title, body, url, status) VALUES (?,?,?,?,?,?)')
    .run(email, type, payload.title || null, payload.body || null, payload.url || null, status);
}

/** Décide pour un compte : 'sent' | raison du filtrage. */
function decide(email, typeId, { member_ids = [], now = new Date(), check } = {}) {
  const t = TYPE.get(typeId);
  const p = pref(email, typeId);
  if (!p.enabled) return 'off';
  if (check && !check(p.opts, email)) return 'filtered';
  if (t.scoped && member_ids.length) {
    const f = followed(email);
    const me = userByEmail(email);
    if (!member_ids.some((id) => f.has(id) || (me && me.member_id === id))) return 'filtered';
  }
  const s = userSettings(email);
  if (s.pause_until && new Date(s.pause_until) > now) return 'paused';
  if (inQuiet(s, now)) {
    const pass = (t.cls === 'scheduled' && s.quiet_allow_scheduled) || (t.cls === 'health' && s.quiet_allow_health);
    if (!pass) return 'quiet';
  }
  return 'sent';
}

/**
 * Envoie une notification d'un type donné.
 *  to : liste d'e-mails | 'parents' (tous les comptes)
 *  opts.actor : e-mail de la personne à l'origine (jamais destinataire)
 *  opts.member_ids : personnes concernées (filtre « personnes suivies » pour les types concernés)
 *  opts.check(opts, email) : filtre propre au type (ex. seuil de température)
 */
async function send(typeId, to, payload, opts = {}) {
  if (!TYPE.has(typeId)) throw new Error(`Type de notification inconnu : ${typeId}`);
  const list = to === 'parents' ? users().map((u) => u.email) : [...new Set(to || [])];
  let n = 0;
  for (const email of list) {
    if (opts.actor && email === opts.actor) continue;
    let status = decide(email, typeId, opts);
    if (status === 'sent' && !hasDevice(email)) status = 'nodevice';
    // les choix explicites (type désactivé, personne non suivie) ne remplissent pas l'historique
    if (status !== 'off' && status !== 'filtered') log(email, typeId, payload, status);
    if (status !== 'sent') continue;
    const ok = await push.sendTo(email, { ...payload, type: typeId });
    if (!ok) db.prepare("UPDATE notif_history SET status = 'failed' WHERE id = (SELECT MAX(id) FROM notif_history WHERE email = ?)").run(email);
    n += ok;
  }
  return n;
}

/** Destinataires des rappels concernant ces personnes (routines, tâches…) : tous les comptes,
 *  le filtre « personnes suivies » s'applique ensuite dans send(). Sans personne → tout le monde. */
const forMembers = () => users().map((u) => u.email);
/** Comptes associés à un membre (cycle, suivi perso). */
const accountsOf = (memberId) => db.prepare('SELECT email FROM users WHERE member_id = ?').all(memberId).map((u) => u.email);

// ---------------------------------------------------------------- regroupement (liste de courses, menus)
const buckets = new Map();
const GROUP_DELAY = Number(process.env.NOTIF_GROUP_DELAY_MS) || 3 * 60000; // 3 min sans nouvelle modification
const GROUP_MAX = 15 * 60000;
/**
 * Accumule des événements (même type, même auteur) puis appelle flush(events) une seule fois
 * après GROUP_DELAY sans nouvel événement (au plus tard GROUP_MAX après le premier).
 */
function group(typeId, actor, event, flush) {
  const key = `${typeId}|${actor}`;
  let b = buckets.get(key);
  if (!b) { b = { events: [], first: Date.now(), timer: null, flush }; buckets.set(key, b); }
  b.events.push(event);
  b.flush = flush;
  clearTimeout(b.timer);
  const wait = Math.max(0, Math.min(GROUP_DELAY, b.first + GROUP_MAX - Date.now()));
  b.timer = setTimeout(() => {
    buckets.delete(key);
    Promise.resolve(b.flush(b.events)).catch((e) => console.error('[notif] regroupement', e.message));
  }, wait);
  if (b.timer.unref) b.timer.unref();
}
async function flushAll() {
  const all = [...buckets.values()];
  buckets.clear();
  for (const b of all) { clearTimeout(b.timer); await b.flush(b.events); }
}

// ---------------------------------------------------------------- événements entre parents
const H = 3600000;
const hm = (d) => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const fr1 = (v) => String(Math.round(v * 10) / 10).replace('.', ',');
const memberRow = (id) => db.prepare('SELECT * FROM members WHERE id = ?').get(Number(id));
const listNames = (names, max = 5) => {
  const u = [...new Set(names)];
  return u.slice(0, max).join(', ') + (u.length > max ? ` +${u.length - max}` : '');
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Liste concernée : son nom n'est cité que s'il y en a plusieurs. ids : listes touchées (undefined = inconnue). */
function shoppingScope(ids) {
  const lists = db.prepare('SELECT id, name FROM shopping_lists').all();
  const uniq = [...new Set(ids)];
  const list = lists.length > 1 && uniq.length === 1 ? lists.find((l) => l.id === uniq[0]) : null;
  return {
    label: list ? ` · ${list.name}` : '',
    left: list ? db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE checked = 0 AND list_id = ?').get(list.id).n
      : db.prepare('SELECT COUNT(*) AS n FROM shopping_items WHERE checked = 0').get().n,
    url: `/#/repas?t=courses${list ? `&l=${list.id}` : ''}`,
  };
}

const events = {
  async temperature(actor, t) {
    const m = memberRow(t.member_id);
    if (!m) return;
    const v = Number(t.value);
    const dot = v >= 39 ? '🔴' : v >= 38 ? '🟠' : v >= 37.5 ? '🟡' : '🟢';
    await send('fam_temp', 'parents', {
      title: `🌡️ ${m.avatar} ${m.name} : ${fr1(v)} °C ${dot}`,
      body: `Mesurée par ${nameOf(actor)} à ${hm(t.taken_at)}${t.method ? ` (${t.method})` : ''}`,
      tag: `fam-temp-${m.id}`, url: `/#/sante?m=${m.id}`,
    }, { actor, member_ids: [m.id], check: (o) => o.min === 'all' || v >= Number(o.min) });
  },
  async intake(actor, it) {
    const m = memberRow(it.member_id);
    const med = db.prepare('SELECT * FROM medications WHERE id = ?').get(it.medication_id);
    if (!m || !med) return;
    const dose = it.dose ? ` ${fr1(it.dose)} ${it.unit || med.unit || ''}`.trimEnd() : '';
    const next = med.min_interval_h ? ` · prochaine prise dès ${hm(new Date(it.taken_at).getTime() + med.min_interval_h * H)}` : '';
    await send('fam_med', 'parents', {
      title: `💊 ${m.avatar} ${m.name} a eu ${med.name}${dose}`,
      body: `À ${hm(it.taken_at)}, par ${nameOf(actor)}${next}`,
      tag: `fam-med-${m.id}`, url: `/#/sante?m=${m.id}`,
    }, { actor, member_ids: [m.id] });
  },
  async careDose(actor, t, time) {
    const m = memberRow(t.member_id);
    if (!m) return;
    await send('fam_care', 'parents', {
      title: `✅ ${t.emoji || '💊'} ${t.name} de ${m.name} ${m.role === 'enfant' ? 'donné' : 'pris'}`,
      body: `Coché par ${nameOf(actor)} · prise de ${time}`,
      tag: `fam-care-${t.id}`, url: '/#/sante?t=traitements',
    }, { actor, member_ids: [m.id] });
  },
  /** kind : add | check | uncheck | remove ; names : articles concernés ; list : liste touchée */
  shopping(actor, kind, names, list) {
    group('fam_shopping', actor, { kind, names, list }, async (evs) => {
      const by = (k) => evs.filter((e) => e.kind === k).flatMap((e) => e.names);
      const added = by('add'); const removed = by('remove'); const checked = by('check');
      const { left, label, url } = shoppingScope(evs.map((e) => e.list));
      const who = nameOf(actor);
      const build = (all) => {
        const parts = [];
        if (added.length) parts.push(`${added.length} ajouté${added.length > 1 ? 's' : ''}`);
        if (all && removed.length) parts.push(`${removed.length} retiré${removed.length > 1 ? 's' : ''}`);
        if (all && checked.length) parts.push(`${checked.length} coché${checked.length > 1 ? 's' : ''}`);
        if (!parts.length) return null;
        const title = added.length && parts.length === 1
          ? `🛒 ${who} a ajouté ${added.length > 1 ? `${added.length} articles` : `« ${added[0]} »`}`
          : `🛒 ${who} a modifié la liste : ${parts.join(', ')}`;
        const names = added.length ? listNames(added) : listNames([...removed, ...checked]);
        return { title, body: `${cap(names)} · ${left} article${left > 1 ? 's' : ''} à acheter${label}`, tag: 'fam-shopping', url };
      };
      const pAdd = build(false); const pAll = build(true);
      for (const email of users().map((u) => u.email)) {
        if (email === actor) continue;
        const what = pref(email, 'fam_shopping').opts.what;
        const p = what === 'all' ? pAll : pAdd;
        if (p) await send('fam_shopping', [email], p, { actor });
      }
    });
  },
  async shoppingDone(actor, count, list, store) {
    if (!count) return;
    const { label, url } = shoppingScope([list]);
    const shop = store && db.prepare('SELECT name FROM stores WHERE id = ?').get(store);
    await send('fam_shopping_done', 'parents', {
      title: `🧾 Courses faites par ${nameOf(actor)}${shop ? ` · ${shop.name}` : ''}`,
      body: `${count} article${count > 1 ? 's' : ''} acheté${count > 1 ? 's' : ''} et retiré${count > 1 ? 's' : ''} de la liste${label}`,
      tag: 'fam-shopping', url,
    }, { actor });
  },
  async shoppingFromMenus(actor, count, list) {
    group('fam_shopping', actor, { kind: 'add', names: [`${count} articles des menus`], list }, async () => {
      const { left, label, url } = shoppingScope([list]);
      await send('fam_shopping', 'parents', {
        title: `🛒 ${nameOf(actor)} a préparé la liste depuis les menus`,
        body: `${count} article${count > 1 ? 's' : ''} ajouté${count > 1 ? 's' : ''} · ${left} à acheter${label}`,
        tag: 'fam-shopping', url,
      }, { actor });
    });
  },
  async taskNew(actor, task) {
    const ids = Array.isArray(task.member_ids) ? task.member_ids : JSON.parse(task.member_ids || '[]');
    const kids = new Set(members().filter((m) => m.role === 'enfant').map((m) => m.id));
    const names = ids.map((id) => memberRow(id)).filter(Boolean).map((m) => m.name);
    const due = task.due_date ? ` · pour le ${new Date(`${task.due_date}T12:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'short' })}` : '';
    await send('fam_task_new', 'parents', {
      title: `📋 Nouvelle tâche de ${nameOf(actor)}`,
      body: `${task.icon ? `${task.icon} ` : ''}${task.title}${names.length ? ` — ${names.join(', ')}` : ''}${due}`,
      tag: `fam-task-${task.id}`, url: '/#/taches',
    }, {
      actor,
      check: (o, email) => {
        if (o.scope === 'all') return true;
        const me = userByEmail(email);
        const mine = me && ids.includes(me.member_id);
        if (o.scope === 'mine') return mine;
        return mine || !ids.length || ids.some((id) => kids.has(id));
      },
    });
  },
  async taskDone(actor, task) {
    await send('fam_task_done', 'parents', {
      title: `🎉 ${nameOf(actor)} a terminé une tâche`,
      body: `${task.icon ? `${task.icon} ` : ''}« ${task.title} »`,
      tag: `fam-task-${task.id}`, url: '/#/taches',
    }, { actor });
  },
  meals(actor, label) {
    group('fam_meals', actor, { label }, async (evs) => {
      const labels = [...new Set(evs.map((e) => e.label).filter(Boolean))];
      await send('fam_meals', 'parents', {
        title: `🍽️ ${nameOf(actor)} a modifié les menus`,
        body: labels.length ? `${labels.length} repas : ${listNames(labels, 4)}` : 'Menus de la semaine mis à jour',
        tag: 'fam-meals', url: '/#/repas',
      }, { actor });
    });
  },
  expense(actor, e) {
    group('fam_expense', actor, e, async (evs) => {
      const eur = (v) => v.toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
      const total = evs.reduce((s, x) => s + x.amount, 0);
      const list = evs.slice(0, 4).map((x) => `${x.merchant || x.label} ${eur(x.amount)}`).join(' · ') + (evs.length > 4 ? ` +${evs.length - 4}` : '');
      await send('fam_expense', 'parents', {
        title: evs.length > 1 ? `💳 ${nameOf(actor)} a ajouté ${evs.length} dépenses` : `💳 ${nameOf(actor)} a ajouté une dépense`,
        body: evs.length > 1 ? `${list} — ${eur(total)}` : list,
        tag: 'fam-expense', url: '/#/depenses',
      }, { actor });
    });
  },
  async message(actor, msg) {
    await send('fam_message', 'parents', {
      title: '💬 Nouveau message sur l\'écran',
      body: `${msg.icon ? `${msg.icon} ` : ''}« ${msg.text} » — ${nameOf(actor)}`,
      tag: 'fam-message', url: '/#/ecran',
    }, { actor });
  },
};
/** Les événements ne doivent jamais faire échouer la requête qui les déclenche. */
const fire = (name, ...args) => {
  try {
    Promise.resolve(events[name](...args)).catch((e) => console.error(`[notif] ${name}`, e.message));
  } catch (e) { console.error(`[notif] ${name}`, e.message); }
};

// ---------------------------------------------------------------- API /api/notifications
const router = express.Router();
const wrap = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (e) {
    res.status(e.status || 500).json({ error: e.message || 'Erreur serveur' });
  }
};
const badReq = (m) => Object.assign(new Error(m), { status: 400 });
/** Les deux parents peuvent régler les notifications l'un de l'autre (comptes de confiance). */
function target(req) {
  const email = req.query.email || req.body?.email || req.user.email;
  if (!userByEmail(email)) throw badReq('Compte inconnu');
  return email;
}

function stateFor(email) {
  const s = userSettings(email);
  const me = userByEmail(email);
  const cycleMember = (id) => db.prepare('SELECT 1 FROM cycle_profiles WHERE member_id = ?').get(id);
  return {
    email,
    accounts: users().map((u) => ({ email: u.email, member_id: u.member_id, name: nameOf(u.email), devices: db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE email = ?').get(u.email).n })),
    groups: GROUPS,
    types: TYPES.filter((t) => t.group !== 'cycle' || (me && me.member_id && cycleMember(me.member_id))).map((t) => {
      const p = pref(email, t.id);
      const { opts, def, ...rest } = t;
      return { ...rest, options: opts || [], enabled: p.enabled, values: p.opts };
    }),
    settings: { ...s, members: [...followed(email)], members_custom: !!s.members, paused: !!(s.pause_until && new Date(s.pause_until) > new Date()) },
    devices: db.prepare('SELECT endpoint, user_agent, created_at FROM push_subscriptions WHERE email = ? ORDER BY created_at DESC').all(email)
      .map((d) => ({ id: d.endpoint.slice(-24), endpoint: d.endpoint, user_agent: d.user_agent, created_at: d.created_at })),
    household: { morning_digest: getSetting('morning_digest', '07:00'), temp_reminder_h: getSetting('health_temp_reminder_h', 4) },
    history: db.prepare('SELECT * FROM notif_history WHERE email = ? ORDER BY id DESC LIMIT 60').all(email),
  };
}

router.get('/', wrap((req) => stateFor(target(req))));

router.put('/types/:type', wrap((req) => {
  const email = target(req);
  const t = TYPE.get(req.params.type) || (() => { throw badReq('Type inconnu'); })();
  const cur = pref(email, t.id);
  const b = req.body || {};
  const enabled = 'enabled' in b ? !!b.enabled : cur.enabled;
  const opts = { ...cur.opts };
  for (const o of t.opts || []) {
    if (b.opts && o.key in b.opts) {
      if (!o.choices.some(([v]) => v === b.opts[o.key])) throw badReq('Option invalide');
      opts[o.key] = b.opts[o.key];
    }
  }
  db.prepare(`INSERT INTO notif_prefs(email, type, enabled, opts) VALUES (?,?,?,?)
              ON CONFLICT(email, type) DO UPDATE SET enabled = excluded.enabled, opts = excluded.opts`)
    .run(email, t.id, enabled ? 1 : 0, JSON.stringify(opts));
  return stateFor(email);
}));

// tout un groupe d'un coup
router.put('/groups/:group', wrap((req) => {
  const email = target(req);
  const enabled = !!(req.body || {}).enabled;
  const tx = db.transaction(() => {
    for (const t of TYPES.filter((x) => x.group === req.params.group)) {
      const cur = pref(email, t.id);
      db.prepare(`INSERT INTO notif_prefs(email, type, enabled, opts) VALUES (?,?,?,?)
                  ON CONFLICT(email, type) DO UPDATE SET enabled = excluded.enabled`).run(email, t.id, enabled ? 1 : 0, JSON.stringify(cur.opts));
    }
  });
  tx();
  return stateFor(email);
}));

router.put('/settings', wrap((req) => {
  const email = target(req);
  userSettings(email);
  const b = req.body || {};
  const set = {};
  for (const k of ['quiet_on', 'quiet_allow_scheduled', 'quiet_allow_health']) if (k in b) set[k] = b[k] ? 1 : 0;
  for (const k of ['quiet_start', 'quiet_end']) {
    if (k in b) { if (!TIME_RE.test(b[k])) throw badReq('Heure invalide'); set[k] = b[k]; }
  }
  if ('members' in b) {
    const valid = new Set(members().map((m) => m.id));
    set.members = b.members == null ? null : JSON.stringify([...new Set(b.members.map(Number))].filter((id) => valid.has(id)));
  }
  if ('pause' in b) {
    // pause : minutes, 'morning' (jusqu'à demain fin des heures calmes) ou null pour reprendre
    let until = null;
    if (b.pause === 'morning') {
      const s = userSettings(email);
      const d = new Date(); d.setDate(d.getDate() + (d.getHours() * 60 + d.getMinutes() < toMin(s.quiet_end) ? 0 : 1));
      const [h, m] = s.quiet_end.split(':').map(Number); d.setHours(h, m, 0, 0);
      until = d.toISOString();
    } else if (b.pause) {
      until = new Date(Date.now() + Math.min(7 * 24 * 60, Math.max(5, Number(b.pause))) * 60000).toISOString();
    }
    set.pause_until = until;
  }
  const keys = Object.keys(set);
  if (keys.length) db.prepare(`UPDATE notif_users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE email = ?`).run(...keys.map((k) => set[k]), email);
  return stateFor(email);
}));

router.put('/household', wrap((req) => {
  const b = req.body || {};
  if ('morning_digest' in b) {
    if (b.morning_digest && !TIME_RE.test(b.morning_digest)) throw badReq('Heure invalide');
    setSetting('morning_digest', b.morning_digest || null);
  }
  if ('temp_reminder_h' in b) setSetting('health_temp_reminder_h', Math.min(24, Math.max(0, Number(b.temp_reminder_h) || 0)));
  return stateFor(target(req));
}));

router.post('/test/:type', wrap(async (req) => {
  const email = target(req);
  const t = TYPE.get(req.params.type) || (() => { throw badReq('Type inconnu'); })();
  const s = SAMPLES[t.id] || { title: `${t.icon} ${t.label}`, body: 'Exemple' };
  const payload = { title: `${s.title}`, body: `${s.body}\n(exemple)`, tag: `test-${t.id}`, url: '/#/notifications' };
  log(email, t.id, payload, 'test');
  const sent = await push.sendTo(email, { ...payload, type: t.id });
  return { sent };
}));

router.delete('/devices', wrap((req) => {
  const email = target(req);
  const ep = String((req.body || {}).endpoint || '');
  db.prepare('DELETE FROM push_subscriptions WHERE email = ? AND endpoint = ?').run(email, ep);
  return stateFor(email);
}));

router.delete('/history', wrap((req) => {
  const email = target(req);
  db.prepare('DELETE FROM notif_history WHERE email = ?').run(email);
  return stateFor(email);
}));

// ménage : 30 jours d'historique
setInterval(() => db.prepare("DELETE FROM notif_history WHERE at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')").run(), 6 * H).unref();

module.exports = {
  TYPES, GROUPS, send, fire, events, group, flushAll, decide, pref, userSettings, followed, inQuiet,
  forMembers, accountsOf, router, stateFor,
};
