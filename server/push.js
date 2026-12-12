'use strict';
const webpush = require('web-push');
const { db, getSetting, setSetting } = require('./db');
const config = require('./config');
const { buildAgenda } = require('./agenda');
const { toKey, pad } = require('./recurrence');

function vapidKeys() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  let keys = getSetting('vapid');
  if (!keys) {
    keys = webpush.generateVAPIDKeys();
    setSetting('vapid', keys);
    console.log('[push] clés VAPID générées et stockées en base');
  }
  return keys;
}

const keys = vapidKeys();
webpush.setVapidDetails(config.vapidSubject, keys.publicKey, keys.privateKey);

function saveSubscription(email, sub, ua) {
  if (!sub || !sub.endpoint || !sub.keys) throw new Error('Abonnement invalide');
  db.prepare(`INSERT INTO push_subscriptions(endpoint, email, p256dh, auth, user_agent) VALUES (?,?,?,?,?)
              ON CONFLICT(endpoint) DO UPDATE SET email = excluded.email, p256dh = excluded.p256dh, auth = excluded.auth`)
    .run(sub.endpoint, email, sub.keys.p256dh, sub.keys.auth, ua || null);
}

function removeSubscription(endpoint) {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

async function sendTo(email, payload) {
  const subs = db.prepare('SELECT * FROM push_subscriptions WHERE email = ?').all(email);
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 900, urgency: 'high' });
      sent++;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) removeSubscription(s.endpoint);
      else console.error('[push]', e.statusCode || '', e.message);
    }
  }
  return sent;
}

/** Qui reçoit le rappel ? Le parent concerné, ou les deux parents si ça concerne un enfant / tout le monde. */
function recipientsFor(memberIds) {
  const users = db.prepare(`SELECT DISTINCT u.email, u.member_id FROM users u
                            JOIN push_subscriptions p ON p.email = u.email`).all();
  const kids = new Set(db.prepare("SELECT id FROM members WHERE role = 'enfant'").all().map((m) => m.id));
  const ids = memberIds || [];
  const concernsKid = ids.some((id) => kids.has(id));
  return users
    .filter((u) => !ids.length || concernsKid || !u.member_id || ids.includes(u.member_id))
    .map((u) => u.email);
}

function minutes(hm) {
  const [h, m] = hm.split(':').map(Number);
  return h * 60 + m;
}

function alreadySent(key) {
  const r = db.prepare('INSERT OR IGNORE INTO notification_log(key) VALUES (?)').run(key);
  return r.changes === 0;
}

async function tick() {
  const now = new Date();
  const today = toKey(now);
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const day = buildAgenda(today, today)[today];
  const members = new Map(db.prepare('SELECT id, name FROM members').all().map((m) => [m.id, m.name]));

  for (const it of day.items) {
    if (!it.start || it.checked) continue;
    const wants = (it.kind === 'routine' && it.notify) ||
      (it.kind === 'task' && db.prepare('SELECT notify FROM tasks WHERE id = ?').get(it.id)?.notify);
    if (!wants) continue;
    const before = it.notify_before || 0;
    const trigger = minutes(it.start) - before;
    // fenêtre de 3 minutes pour rattraper un redémarrage
    if (nowMin < trigger || nowMin > trigger + 3) continue;
    if (alreadySent(`${today}|${it.key}|${trigger}`)) continue;

    const who = (it.member_ids || []).map((id) => members.get(id)).filter(Boolean).join(', ');
    const payload = {
      title: `${it.icon} ${it.start} · ${it.title}`,
      body: (before > 0 ? `Dans ${before} min` : 'C\'est l\'heure !') + (who ? ` — ${who}` : ''),
      tag: it.key,
      url: it.kind === 'task' ? '/#/taches' : '/#/',
    };
    await require('./notify').send(it.kind === 'task' ? 'task_due' : 'routine', 'parents', payload, { member_ids: it.member_ids || [], now });
  }

  // Récap du matin
  const digest = getSetting('morning_digest', '07:00');
  if (digest && nowMin >= minutes(digest) && nowMin <= minutes(digest) + 3 && !alreadySent(`${today}|digest`)) {
    const items = day.items.filter((i) => i.start || i.all_day);
    let mealLine = null;
    try { mealLine = require('./meals').digestLine(now); } catch { /* module repas indisponible */ }
    if (items.length || mealLine) {
      const body = [...items.slice(0, 8).map((i) => `${i.start || '•'} ${i.icon} ${i.title}`), mealLine].filter(Boolean).join('\n');
      await require('./notify').send('digest', 'parents', { title: `☀️ Programme du jour (${items.length})`, body, tag: 'digest', url: '/#/' }, { now });
    }
  }

  db.prepare("DELETE FROM notification_log WHERE sent_at < datetime('now', '-7 days')").run();
}

function startScheduler() {
  const loop = () => tick().catch((e) => console.error('[push] tick', e.message));
  // aligné sur le début de chaque minute
  setTimeout(() => { loop(); setInterval(loop, 60000).unref(); }, (60 - new Date().getSeconds()) * 1000 + 500).unref();
}

module.exports = { publicKey: keys.publicKey, saveSubscription, removeSubscription, sendTo, recipientsFor, startScheduler, tick, pad };
