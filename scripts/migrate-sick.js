#!/usr/bin/env node
'use strict';
/*
 * Importe les données de l'ancienne appli « Sick » (sick.db) dans famille.db.
 *
 *   node scripts/migrate-sick.js /chemin/vers/sick.db [--map "Maxime=Papa,Marion=Maman"] [--create] [--dry-run]
 *
 *  - les membres sont associés par prénom (sans tenir compte des accents ni des majuscules) ;
 *    --map force une correspondance « nom dans Sick = nom dans Famille » ;
 *    --create crée les membres introuvables (sinon le script s'arrête et les liste) ;
 *  - date de naissance et poids sont recopiés s'ils sont vides côté Famille ;
 *  - médicaments associés par nom, créés s'ils n'existent pas ;
 *  - relançable sans risque : les mesures et prises déjà présentes ne sont pas dupliquées.
 */
const fs = require('fs');
const Database = require('better-sqlite3');

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && !/=/.test(a));
const flag = (n) => args.includes(`--${n}`);
const mapArg = (() => { const i = args.indexOf('--map'); return i >= 0 ? args[i + 1] || '' : ''; })();

if (!file || !fs.existsSync(file)) {
  console.error('Usage : node scripts/migrate-sick.js /chemin/vers/sick.db [--map "Maxime=Papa"] [--create] [--dry-run]');
  process.exit(1);
}

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const forced = new Map(mapArg.split(',').map((p) => p.split('=').map(norm)).filter((p) => p.length === 2 && p[0] && p[1]));

const src = new Database(file, { readonly: true, fileMustExist: true });
const { db } = require('../server/db');

const sMembers = src.prepare('SELECT * FROM members').all();
const sMeds = src.prepare('SELECT * FROM medications').all();
const sTemps = src.prepare('SELECT * FROM temperatures ORDER BY taken_at').all();
const sIntakes = src.prepare('SELECT * FROM intakes ORDER BY taken_at').all();
console.log(`Sick : ${sMembers.length} membres, ${sMeds.length} médicaments, ${sTemps.length} températures, ${sIntakes.length} prises`);

const fMembers = db.prepare('SELECT * FROM members').all();
const byName = new Map(fMembers.map((m) => [norm(m.name), m]));

// ---- correspondance des membres
const memberMap = new Map();
const missing = [];
for (const m of sMembers) {
  const target = byName.get(forced.get(norm(m.name)) || norm(m.name));
  if (target) memberMap.set(m.id, target);
  else missing.push(m);
}
if (missing.length && !flag('create')) {
  console.error(`\n❌ Membres de Sick sans correspondance : ${missing.map((m) => m.name).join(', ')}`);
  console.error(`   Membres de Famille : ${fMembers.map((m) => m.name).join(', ')}`);
  console.error('   → ajoute --map "NomSick=NomFamille,..." ou --create pour les créer.');
  process.exit(2);
}

const run = db.transaction(() => {
  const stats = { members: 0, meds: 0, temps: 0, intakes: 0, skipped: 0 };

  for (const m of missing) {
    const r = db.prepare(`INSERT INTO members(name, role, color, avatar, position, birthdate, weight_kg) VALUES (?, 'enfant', ?, ?, ?, ?, ?)`)
      .run(m.name, /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#7aa2f7', m.emoji || '🙂', 100 + m.id, m.birthdate, m.weight_kg);
    memberMap.set(m.id, db.prepare('SELECT * FROM members WHERE id = ?').get(r.lastInsertRowid));
    stats.members++;
  }
  for (const m of sMembers) {
    const t = memberMap.get(m.id);
    db.prepare('UPDATE members SET birthdate = COALESCE(birthdate, ?), weight_kg = COALESCE(weight_kg, ?) WHERE id = ?')
      .run(m.birthdate || null, m.weight_kg ?? null, t.id);
    console.log(`  ${m.emoji || ''} ${m.name} → ${t.avatar} ${t.name}`);
  }

  // ---- médicaments
  const medMap = new Map();
  const fMeds = new Map(db.prepare('SELECT * FROM medications').all().map((x) => [norm(x.name), x]));
  for (const m of sMeds) {
    let t = fMeds.get(norm(m.name));
    if (!t) {
      const r = db.prepare('INSERT INTO medications(name, detail, unit, default_dose, min_interval_h, color, archived) VALUES (?,?,?,?,?,?,?)')
        .run(m.name, m.detail, m.unit, m.default_dose, m.min_interval_h, m.color || '#0ea5e9', m.archived ? 1 : 0);
      t = { id: r.lastInsertRowid };
      fMeds.set(norm(m.name), t);
      stats.meds++;
    }
    medMap.set(m.id, t.id);
  }

  // ---- mesures et prises (sans doublon)
  const tExists = db.prepare('SELECT 1 FROM temperatures WHERE member_id = ? AND taken_at = ? AND value = ?');
  const tIns = db.prepare('INSERT INTO temperatures(member_id, value, taken_at, method, note, created_by, created_at) VALUES (?,?,?,?,?,?,?)');
  for (const t of sTemps) {
    const mid = memberMap.get(t.member_id).id;
    if (tExists.get(mid, t.taken_at, t.value)) { stats.skipped++; continue; }
    tIns.run(mid, t.value, t.taken_at, t.method, t.note, t.created_by, t.created_at);
    stats.temps++;
  }
  const iExists = db.prepare('SELECT 1 FROM intakes WHERE member_id = ? AND medication_id = ? AND taken_at = ?');
  const iIns = db.prepare('INSERT INTO intakes(member_id, medication_id, dose, unit, taken_at, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)');
  for (const i of sIntakes) {
    const mid = memberMap.get(i.member_id).id;
    const med = medMap.get(i.medication_id);
    if (iExists.get(mid, med, i.taken_at)) { stats.skipped++; continue; }
    iIns.run(mid, med, i.dose, i.unit, i.taken_at, i.note, i.created_by, i.created_at);
    stats.intakes++;
  }

  if (flag('dry-run')) throw Object.assign(new Error('dry-run'), { stats });
  return stats;
});

try {
  const s = run();
  console.log(`\n✅ Import terminé : ${s.temps} températures, ${s.intakes} prises, ${s.meds} médicaments et ${s.members} membres ajoutés (${s.skipped} déjà présents).`);
} catch (e) {
  if (e.message !== 'dry-run') throw e;
  const s = e.stats;
  console.log(`\n🔎 Simulation (--dry-run, rien n'a été écrit) : ${s.temps} températures, ${s.intakes} prises, ${s.meds} médicaments, ${s.members} membres seraient ajoutés (${s.skipped} déjà présents).`);
}
