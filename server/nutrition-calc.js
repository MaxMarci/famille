'use strict';
/*
 * Module Nutrition : calculs purs (objectifs, conseils). Sans base de données, testables seuls.
 * Métabolisme de base : équation de Mifflin-St Jeor. Ce sont des estimations, pas un avis médical.
 */

const ACTIVITY = {
  sedentaire: { f: 1.2, label: 'Plutôt assis, peu de sport' },
  leger: { f: 1.375, label: 'Un peu actif (1 à 2 séances / semaine)' },
  actif: { f: 1.55, label: 'Actif (3 à 5 séances / semaine)' },
  tres_actif: { f: 1.725, label: 'Très actif (métier physique ou sport quotidien)' },
};
const FLOOR = { h: 1500, f: 1200 };           // jamais d'objectif en dessous
const PACES = [0.25, 0.5];                     // kg par semaine

class ProfileError extends Error {}
const fail = (m) => { throw new ProfileError(m); };
const num = (v) => Number(String(v ?? '').replace(',', '.'));

function ageOn(birthdate, today = new Date()) {
  const [y, m, d] = String(birthdate).split('-').map(Number);
  let age = today.getFullYear() - y;
  if (today.getMonth() + 1 < m || (today.getMonth() + 1 === m && today.getDate() < d)) age -= 1;
  return age;
}

function cleanProfile(b, today = new Date()) {
  const sex = b.sex === 'f' ? 'f' : (b.sex === 'h' ? 'h' : fail('Indiquez le sexe (pour la formule)'));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.birthdate || '')) fail('Date de naissance requise');
  const age = ageOn(b.birthdate, today);
  if (age < 18) fail('Le suivi des calories est réservé aux adultes');
  if (age > 100) fail('Date de naissance à vérifier');
  const height = num(b.height_cm); const weight = num(b.weight_kg);
  if (!(height >= 130 && height <= 230)) fail('Taille à vérifier (en cm)');
  if (!(weight >= 35 && weight <= 300)) fail('Poids à vérifier (en kg)');
  const goal = ['perdre', 'maintenir', 'muscle'].includes(b.goal) ? b.goal : 'maintenir';
  const target = b.target_kg ? num(b.target_kg) : null;
  if (target != null && !(target >= 35 && target <= 300)) fail('Poids visé à vérifier');
  if (target != null && target / (height / 100) ** 2 < 18.5) {
    fail(`Ce poids visé est trop bas pour votre taille (minimum conseillé : ${Math.ceil(18.5 * (height / 100) ** 2)} kg)`);
  }
  const manual = b.kcal_manual ? Math.round(num(b.kcal_manual)) : null;
  if (manual != null && !(manual >= FLOOR[sex] && manual <= 5000)) fail(`Objectif manuel : entre ${FLOOR[sex]} et 5000 kcal`);
  const water = b.water_manual ? Math.round(num(b.water_manual)) : null;
  if (water != null && !(water >= 500 && water <= 4000)) fail('Objectif eau : entre 500 et 4000 ml');
  const pick = (v, list, def) => (list.includes(v) ? v : def);
  const s = b.survey || {};
  return {
    sex, birthdate: b.birthdate, height_cm: height, weight_kg: weight, target_kg: target,
    activity: ACTIVITY[b.activity] ? b.activity : 'leger',
    goal, pace: PACES.includes(num(b.pace)) ? num(b.pace) : 0.25,
    special: pick(b.special, ['', 'grossesse', 'allaitement', 'medical'], ''),
    add_sport: b.add_sport ? 1 : 0,
    kcal_manual: manual, water_manual: water,
    survey: {
      diet: pick(s.diet, ['omnivore', 'pescetarien', 'vegetarien', 'vegan'], 'omnivore'),
      breakfast: pick(s.breakfast, ['toujours', 'parfois', 'jamais'], 'toujours'),
      vegetables: pick(s.vegetables, ['0-1', '2-3', '4-5'], '2-3'),
      fish: pick(s.fish, ['0', '1', '2+'], '1'),
      legumes: pick(s.legumes, ['0', '1', '2+'], '1'),
      sugary: pick(s.sugary, ['jamais', 'parfois', 'souvent'], 'parfois'),
      processed: pick(s.processed, ['rare', 'parfois', 'souvent'], 'parfois'),
      snacking: pick(s.snacking, ['rare', 'parfois', 'souvent'], 'parfois'),
    },
  };
}

function targets(p, today = new Date()) {
  const age = ageOn(p.birthdate, today);
  const h = p.height_cm / 100;
  const bmi = p.weight_kg / h ** 2;
  const bmr = 10 * p.weight_kg + 6.25 * p.height_cm - 5 * age + (p.sex === 'h' ? 5 : -161);
  const tdee = bmr * ACTIVITY[p.activity].f;
  const notes = [];
  let goal = p.goal;
  if (p.special === 'grossesse' || p.special === 'allaitement') {
    goal = 'maintenir';
    notes.push('Grossesse ou allaitement : aucune restriction n\'est calculée. Les besoins augmentent, suivez les repères de votre sage-femme ou médecin.');
  } else if (p.special === 'medical') {
    goal = 'maintenir';
    notes.push('Suivi médical signalé : pas de déficit calculé. Faites valider un objectif par votre médecin, puis saisissez-le en « objectif manuel ».');
  } else if (goal === 'perdre' && bmi < 18.5) {
    goal = 'maintenir';
    notes.push('Votre IMC est déjà bas : aucun objectif de perte de poids n\'est proposé.');
  } else if (goal === 'perdre' && p.target_kg && p.weight_kg <= p.target_kg) {
    goal = 'maintenir';
    notes.push('🎉 Poids visé atteint : l\'objectif passe en maintien.');
  }

  let kcal = tdee;
  if (goal === 'perdre') {
    const wanted = p.pace * 1100;                       // ≈ 7 700 kcal par kg, réparti sur 7 jours
    const deficit = Math.min(wanted, tdee * 0.2);       // jamais plus de 20 % sous la dépense
    kcal = tdee - deficit;
    if (deficit < wanted) notes.push('Rythme adouci pour ne pas descendre de plus de 20 % sous votre dépense.');
  } else if (goal === 'muscle') kcal = tdee + 250;

  if (kcal < FLOOR[p.sex]) {
    kcal = FLOOR[p.sex];
    notes.push(`Objectif relevé au minimum de ${FLOOR[p.sex]} kcal.`);
  }
  if (p.kcal_manual) { kcal = p.kcal_manual; notes.push('Objectif calories saisi à la main.'); }
  kcal = Math.round(kcal / 10) * 10;

  // protéines rapportées à un poids de référence pour ne pas surestimer en cas de surpoids
  const ref = Math.min(p.weight_kg, 27 * h ** 2);
  const perKg = goal === 'perdre' ? 1.6 : goal === 'muscle' ? 1.8 : 1.2;
  const protein = Math.round(Math.min(ref * perKg, (kcal * 0.3) / 4));
  const fat = Math.round((kcal * (goal === 'perdre' ? 0.3 : 0.35)) / 9);
  const carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4));
  const water = p.water_manual || (p.sex === 'h' ? 2000 : 1600);

  const weekly = goal === 'perdre' ? Math.max(0, ((tdee - kcal) * 7) / 7700) : 0;
  const weeks = weekly > 0.05 && p.target_kg && p.target_kg < p.weight_kg ? Math.ceil((p.weight_kg - p.target_kg) / weekly) : null;

  return {
    kcal, protein, carbs, fat, fiber: 30, water,
    bmr: Math.round(bmr), tdee: Math.round(tdee), bmi: Math.round(bmi * 10) / 10,
    goal, weekly_kg: Math.round(weekly * 100) / 100, weeks, notes, floor: FLOOR[p.sex],
  };
}

// MET approximatifs par type de séance (voir module Mon suivi)
const MET = { course: 8.5, marche: 3.5, velo: 6.5, muscu: 4.5, yoga: 2.8, natation: 7, collectif: 7, combat: 8, danse: 5, rando: 5.5, autre: 5 };
function sportKcal(session, weight) {
  if (!session || !weight) return 0;
  const min = session.minutes || 30;
  return Math.round((((MET[session.kind] || 5) - 1) * weight * min) / 60 / 10) * 10;
}

// ---------------------------------------------------------------- conseils
const SOURCES = {
  protein: {
    omnivore: 'œufs, volaille, poisson, fromage blanc, lentilles',
    pescetarien: 'poisson, œufs, fromage blanc, lentilles, tofu',
    vegetarien: 'œufs, fromage blanc, lentilles, pois chiches, tofu',
    vegan: 'tofu, tempeh, lentilles, pois chiches, haricots rouges',
  },
};

/**
 * @param c { profile, targets, totals, water, count, isToday, hour, week: {days, kcal, protein, fiber}, alcoholWeek }
 * Renvoie au plus 4 conseils { icon, text, level: 'info' | 'good' | 'warn' }, les plus importants d'abord.
 */
function advice(c) {
  const out = [];
  const add = (prio, icon, text, level = 'info') => out.push({ prio, icon, text, level });
  const { profile: p, targets: t, totals: x, water, count, isToday, hour, week } = c;
  const s = p.survey;
  const src = SOURCES.protein[s.diet];
  const advanced = count > 0 && x.kcal >= t.kcal * 0.6;

  if (week && week.days >= 3 && week.kcal < t.floor * 0.85) {
    add(100, '🫶', `Sur les derniers jours notés, l'apport est bien en dessous de ${t.floor} kcal. Manger trop peu n'aide pas : complétez vos repas, et si c'est un choix ou une difficulté, parlez-en à un médecin.`, 'warn');
  }
  if (advanced && x.protein < t.protein * 0.6) add(80, '🥚', `Peu de protéines aujourd'hui (${Math.round(x.protein)} / ${t.protein} g). Idées : ${src}.`);
  if (advanced && x.fiber < 15) add(60, '🥦', 'Peu de fibres pour l\'instant : une portion de légumes, un fruit ou du pain complet aide à tenir jusqu\'au prochain repas.');
  if (count > 0 && x.kcal > t.kcal * 1.1) add(75, '⚖️', 'Objectif dépassé aujourd\'hui : rien à compenser ni à sauter demain, c\'est la moyenne de la semaine qui compte.');
  if (count >= 3 && x.kcal >= t.kcal * 0.9 && x.kcal <= t.kcal * 1.05 && x.protein >= t.protein * 0.8) add(70, '🌟', 'Belle journée : calories et protéines dans la cible.', 'good');
  if (isToday && hour >= 15 && water < t.water * 0.5) add(65, '💧', `Pensez à boire : ${(water / 1000).toLocaleString('fr-FR')} L sur ${(t.water / 1000).toLocaleString('fr-FR')} L.`);
  if (x.salt > 7) add(55, '🧂', 'Journée salée (plus de 7 g) : charcuterie, fromage, pain et plats préparés sont les principales sources.');
  if (count > 0 && x.satfat * 9 > t.kcal * 0.14) add(45, '🧈', 'Beaucoup de graisses saturées aujourd\'hui : privilégiez huile d\'olive ou de colza, noix et poisson aux prochains repas.');

  if (week && week.days >= 3) {
    if (week.protein < t.protein * 0.75) add(50, '🍳', `Protéines en moyenne à ${Math.round(week.protein)} g / jour sur la semaine : en mettre à chaque repas (${src}).`);
    if (week.kcal > t.kcal * 1.15) add(48, '📊', `Moyenne de ${Math.round(week.kcal)} kcal sur les jours notés. Regardez les collations et les boissons, souvent le plus simple à ajuster.`);
    else if (week.kcal >= t.floor && Math.abs(week.kcal - t.kcal) <= t.kcal * 0.08) add(40, '📈', 'Régularité au top : votre moyenne de la semaine est sur l\'objectif.', 'good');
  }
  // conseils tirés du questionnaire (priorité basse, ils tournent d'un jour à l'autre)
  const habits = [];
  if (s.vegetables !== '4-5') habits.push(['🥕', 'Repère simple : des légumes à midi et le soir, la moitié de l\'assiette. Les surgelés nature comptent aussi.']);
  if (s.sugary === 'souvent') habits.push(['🥤', 'Boissons sucrées : en remplacer une par de l\'eau (pétillante, avec du citron) est un des changements les plus efficaces.']);
  if (s.fish !== '2+' && (s.diet === 'omnivore' || s.diet === 'pescetarien')) habits.push(['🐟', 'Poisson deux fois par semaine, dont un gras (sardine, maquereau, saumon).']);
  if (s.legumes !== '2+') habits.push(['🫘', 'Légumes secs au moins deux fois par semaine : lentilles, pois chiches, haricots.']);
  if (s.processed === 'souvent') habits.push(['🥫', 'Plats préparés fréquents : comparez avec le scanner et gardez ceux avec une liste d\'ingrédients courte.']);
  if (s.snacking === 'souvent') habits.push(['🍎', 'Grignotage : prévoir une vraie collation (fruit + yaourt ou poignée de noix) évite de picorer.']);
  if (s.breakfast === 'jamais') habits.push(['🌅', 'Pas de petit-déjeuner : ce n\'est pas obligatoire, mais surveillez la fringale de 11 h.']);
  if (c.alcoholWeek > 10) habits.push(['🍷', 'Plus de 10 verres sur 7 jours : au-delà du repère de santé, et beaucoup de calories liquides.']);
  habits.push(['🍽️', 'Manger assis, sans écran, aide à sentir quand on n\'a plus faim.']);
  const start = c.dayIndex || 0;
  for (let i = 0; i < Math.min(2, habits.length); i++) {
    const h = habits[(start + i) % habits.length];
    add(10 - i, h[0], h[1]);
  }
  return out.sort((a, b) => b.prio - a.prio).slice(0, 4).map(({ prio, ...rest }) => rest);
}

module.exports = { ACTIVITY, FLOOR, ProfileError, ageOn, cleanProfile, targets, sportKcal, advice };
