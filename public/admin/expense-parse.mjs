// Analyse des dépenses — partagé entre le navigateur (saisie sur une ligne) et le serveur (texte OCR d'un ticket).
// Aucune dépendance : fonctions pures, testées dans test/expenses.test.js.

export const CATEGORIES = [
  { id: 'courses', icon: '🛒', label: 'Courses' },
  { id: 'carburant', icon: '⛽', label: 'Carburant' },
  { id: 'resto', icon: '🍽️', label: 'Restaurant' },
  { id: 'maison', icon: '🏠', label: 'Maison & bricolage' },
  { id: 'sante', icon: '💊', label: 'Santé' },
  { id: 'enfants', icon: '🧸', label: 'Enfants' },
  { id: 'vetements', icon: '👕', label: 'Vêtements' },
  { id: 'loisirs', icon: '🎟️', label: 'Loisirs & sorties' },
  { id: 'transport', icon: '🚗', label: 'Auto & transport' },
  { id: 'cadeaux', icon: '🎁', label: 'Cadeaux' },
  { id: 'autre', icon: '💳', label: 'Autre' },
];

// Enseignes connues → nom propre + catégorie. Le motif est cherché dans le texte en majuscules sans accents.
const BRANDS = [
  ['E\\.?\\s?LECLERC|LECLERC', 'E.Leclerc', 'courses'], ['CARREFOUR\\s*(MARKET|CITY|CONTACT|EXPRESS)?', 'Carrefour', 'courses'],
  ['INTERMARCHE', 'Intermarché', 'courses'], ['AUCHAN', 'Auchan', 'courses'], ['\\bLIDL\\b', 'Lidl', 'courses'], ['\\bALDI\\b', 'Aldi', 'courses'],
  ['SUPER\\s?U\\b|HYPER\\s?U\\b|U\\s?EXPRESS|MAGASINS?\\s?U\\b', 'Super U', 'courses'], ['\\bCASINO\\b', 'Casino', 'courses'],
  ['MONOPRIX', 'Monoprix', 'courses'], ['FRANPRIX', 'Franprix', 'courses'], ['\\bNETTO\\b', 'Netto', 'courses'], ['GRAND\\s?FRAIS', 'Grand Frais', 'courses'],
  ['BIOCOOP', 'Biocoop', 'courses'], ['\\bPICARD\\b', 'Picard', 'courses'], ['\\bSPAR\\b', 'Spar', 'courses'], ['COCCINELLE', 'Coccinelle', 'courses'],
  ['BOULANGERIE|PATISSERIE', null, 'courses', 'Boulangerie'], ['BOUCHERIE|CHARCUTERIE', null, 'courses', 'Boucherie'], ['PRIMEUR', null, 'courses', 'Primeur'],
  ['TOTAL\\s?ENERGIES|STATION\\s?TOTAL|\\bTOTAL\\s?ACCESS', 'TotalEnergies', 'carburant'], ['\\bESSO\\b', 'Esso', 'carburant'], ['\\bAVIA\\b', 'Avia', 'carburant'],
  ['\\bSHELL\\b', 'Shell', 'carburant'], ['\\bBP\\b', 'BP', 'carburant'], ['GAZOLE|GASOIL|SP\\s?95|SP\\s?98|E10\\b|SANS\\s?PLOMB|CARBURANT', null, 'carburant'],
  ['MC\\s?DONALD|MCDO', "McDonald's", 'resto'], ['BURGER\\s?KING', 'Burger King', 'resto'], ['\\bKFC\\b', 'KFC', 'resto'], ['DOMINO', "Domino's", 'resto'],
  ['RESTAURANT|BRASSERIE|PIZZERIA|\\bCAFE\\b|\\bBAR\\b|KEBAB|SUSHI|TRAITEUR', null, 'resto'],
  ['LEROY\\s?MERLIN', 'Leroy Merlin', 'maison'], ['CASTORAMA', 'Castorama', 'maison'], ['BRICOMARCHE', 'Bricomarché', 'maison'], ['BRICO\\s?DEPOT', 'Brico Dépôt', 'maison'],
  ['MR\\.?\\s?BRICOLAGE', 'Mr.Bricolage', 'maison'], ['\\bIKEA\\b', 'Ikea', 'maison'], ['\\bACTION\\b', 'Action', 'maison'], ['\\bGIFI\\b', 'Gifi', 'maison'],
  ['JARDILAND|TRUFFAUT|GAMM\\s?VERT|BOTANIC', null, 'maison'], ['BOULANGER\\s?ELECTRO|DARTY|FNAC', null, 'maison'],
  ['PHARMACIE|PARAPHARMACIE', null, 'sante', 'Pharmacie'], ['OPTIC|OPTICIEN|LABORATOIRE|DENTAIRE|MEDECIN|DOCTEUR', null, 'sante'],
  ['DECATHLON', 'Decathlon', 'loisirs'], ['CINEMA|CINE\\b|PATHE|MEGARAMA|CGR', null, 'loisirs'], ['CULTURA', 'Cultura', 'loisirs'],
  ['KIABI', 'Kiabi', 'vetements'], ['\\bZARA\\b|\\bH\\s?&\\s?M\\b|JULES|CELIO|PRIMARK|GEMO|LA\\s?HALLE|C\\s?&\\s?A\\b|VERTBAUDET|OKAIDI|TAPE\\s?A\\s?L.OEIL', null, 'vetements'],
  ['KING\\s?JOUET|JOUE\\s?CLUB|LA\\s?GRANDE\\s?RECRE|TOYS|JOUET', null, 'enfants'],
  ['PEAGE|AUTOROUTE|APRR|VINCI|PARKING|SNCF|NORAUTO|FEU\\s?VERT|MIDAS|SPEEDY|CONTROLE\\s?TECH', null, 'transport'],
];
const KEYWORDS = [
  ['courses', /\b(course|courses|supermarch|hyper|epicerie|marche|pain|boulang)/],
  ['carburant', /\b(essence|gazole|gasoil|plein|carburant|station)/],
  ['resto', /\b(resto|restaurant|pizza|kebab|burger|sushi|cafe|apero|bar)\b/],
  ['sante', /\b(pharma|medecin|docteur|dentiste|kine|ortho|opticien|lunettes|doliprane)/],
  ['enfants', /\b(ecole|cantine|creche|nounou|judo|danse|jouet|cartable|fourniture)/],
  ['vetements', /\b(vetement|chaussure|pull|pantalon|manteau|basket)/],
  ['loisirs', /\b(cinema|cine|concert|piscine|parc|musee|livre|sortie|jeu)/],
  ['transport', /\b(peage|parking|garage|pneu|train|bus|taxi|vidange)/],
  ['maison', /\b(bricolage|brico|jardin|meuble|deco|ampoule|peinture|outil)/],
  ['cadeaux', /\b(cadeau|anniv|anniversaire|noel|fete)/],
];

const deaccent = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const pad = (n) => String(n).padStart(2, '0');
export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function brandOf(text) {
  const up = deaccent(String(text || '')).toUpperCase();
  for (const [re, name, cat, generic] of BRANDS) {
    if (new RegExp(re).test(up)) return { name, category: cat, generic: generic || null, re: new RegExp(re) };
  }
  return null;
}
export function guessCategory(text) {
  const b = brandOf(text);
  if (b) return b.category;
  const low = deaccent(String(text || '')).toLowerCase();
  for (const [cat, re] of KEYWORDS) if (re.test(low)) return cat;
  return null;
}

/** "12,50" "12.50" "1 234,56" "12€50" → 12.5 */
function num(s) {
  const n = Number(String(s).replace(/[\s ']/g, '').replace(/€/, '.').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

// ------------------------------------------------------------------ dates
const MONTHS = { janv: 1, jan: 1, fev: 2, fevr: 2, mars: 3, mar: 3, avr: 4, avril: 4, mai: 5, juin: 6, juil: 7, aout: 8, sept: 9, sep: 9, oct: 10, nov: 11, dec: 12 };
const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

function validDate(y, m, d, today) {
  if (y < 100) y += 2000;
  const dt = new Date(y, m - 1, d, 12);
  if (dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
  const max = new Date(today); max.setDate(max.getDate() + 1);
  const min = new Date(today); min.setFullYear(min.getFullYear() - 2);
  if (dt > max || dt < min) return null;
  return dayKey(dt);
}

/** Dates numériques d'un texte (ticket) : 12/11/2026, 12.11.26, 12-11-2026, 2026-11-12, 12 nov 2026 */
export function findDates(text, today = new Date()) {
  const out = [];
  const t = deaccent(text).toLowerCase();
  const re = /(?<!\d)(\d{1,2})\s?[/.\-]\s?(\d{1,2})\s?[/.\-]\s?(\d{2}|\d{4})(?!\d)/g;
  let m;
  while ((m = re.exec(t))) { const d = validDate(+m[3], +m[2], +m[1], today); if (d) out.push({ day: d, index: m.index }); }
  const iso = /(?<!\d)(20\d{2})-(\d{2})-(\d{2})(?!\d)/g;
  while ((m = iso.exec(t))) { const d = validDate(+m[1], +m[2], +m[3], today); if (d) out.push({ day: d, index: m.index }); }
  const lit = /(?<!\d)(\d{1,2})\s+(janv|jan|fevr|fev|mars|mar|avril|avr|mai|juin|juil|aout|sept|sep|oct|nov|dec)[a-z]*\.?\s+(\d{4}|\d{2})(?!\d)/g;
  while ((m = lit.exec(t))) { const d = validDate(+m[3], MONTHS[m[2]], +m[1], today); if (d) out.push({ day: d, index: m.index }); }
  return out.sort((a, b) => a.index - b.index);
}

// ------------------------------------------------------------------ ticket (texte OCR)
const TOTAL_RULES = [
  [/net\s*a\s*payer|a\s*payer|montant\s*(a\s*)?payer|total\s*a\s*payer/, 10],
  [/montant\s*(reel|du)?\b.*(eur|€)|(eur|€).*montant/, 9],       // facturette CB : « MONTANT REEL  45,30 EUR »
  [/total\s*ttc|ttc\s*total/, 9],
  [/\btotal\b(?!\s*(ht|tva|remise|economie|points|articles?|fidel))/, 8],
  [/\b(debit|achat)\b/, 7],
  [/\b(cb|carte|visa|mastercard|cb\s*emv|paiement|regle|reglement|sans\s*contact)\b/, 6],
  [/\bmontant\b/, 5],
];
const NOT_TOTAL = /(tva|\bht\b|rendu|a\s*rendre|monnaie|economi|remise|reduction|cagnotte|fidelit|points?|avoir|nb\s*art|nombre\s*d.articles|sous[\s-]*total|taux|base|prix\s*unit|\/\s*kg|€\s*\/|x\s*\d)/;
const AMOUNT_RE = /(?<![\d,.])(\d{1,4}(?:[  ]\d{3})?)\s?[,.]\s?(\d{2})(?![\d])\s*(?:€|eur|e\b)?/gi;

/** Corrige les confusions OCR fréquentes dans les nombres (O→0, l/I→1, S→5) */
function fixDigits(line) {
  return line.replace(/(?<=\d)[oO](?=[\d,.\s]|$)|(?<=[\d,.])[oO]/g, '0')
    .replace(/(?<=\d[,.]\d?)[lI|]|(?<=[,.])[lI|](?=\d)/g, '1')
    .replace(/(?<=\d[,.])S|(?<=[,.]\d)S/g, '5');
}
function amountsIn(line) {
  const out = [];
  let m;
  AMOUNT_RE.lastIndex = 0;
  while ((m = AMOUNT_RE.exec(line))) {
    const v = num(`${m[1].replace(/[  ]/g, '')}.${m[2]}`);
    if (v != null && v > 0 && v < 20000) out.push(v);
  }
  return out;
}

const JUNK_LINE = /^(ticket|facture|duplicata|client|carte|cb\b|visa|mastercard|debit|credit|sans contact|contactless|a conserver|merci|bienvenue|bonjour|au revoir|le\b|tel|t[eé]l[eé]phone|fax|siret|siren|rcs|tva|n[o°]|www|http|caisse|caissier|hote|vendeur|magasin|date|heure|montant|transaction|terminal|commer[cç]ant|commande|cpt|tpe|auto|a00|emv|contact|pin|code|ticket client|ticket commer)/i;

/**
 * Analyse le texte OCR d'un ticket de caisse ou d'une facturette CB.
 * → { amount, date, merchant, category, confidence: {amount, date, merchant} }
 */
export function parseReceipt(text, today = new Date()) {
  const raw = String(text || '');
  const lines = raw.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const res = { amount: null, date: null, merchant: null, category: null, confidence: { amount: 0, date: 0, merchant: 0 } };

  // --- montant : la ligne « total / à payer / montant » la plus sûre, sinon le plus gros montant
  let best = null;
  lines.forEach((l, i) => {
    const low = deaccent(fixDigits(l)).toLowerCase();
    let vals = amountsIn(fixDigits(l));
    // le montant est parfois sur la ligne suivante (« TOTAL » puis « 45,30 € »)
    let nextLine = false;
    if (!vals.length && i + 1 < lines.length) { vals = amountsIn(fixDigits(lines[i + 1])); nextLine = true; }
    if (!vals.length) return;
    if (NOT_TOTAL.test(low) && !/a\s*payer|total\s*ttc/.test(low)) return;
    for (const [re, score] of TOTAL_RULES) {
      if (re.test(low)) {
        const v = Math.max(...vals);
        const s = score - (nextLine ? 1 : 0) + i / 1000; // à score égal, la ligne la plus basse (le total vient après les articles)
        if (!best || s > best.s || (Math.floor(s) === Math.floor(best.s) && v > best.v)) best = { v, s };
        break;
      }
    }
  });
  if (best) { res.amount = best.v; res.confidence.amount = best.s >= 8 ? 0.9 : 0.7; }
  else {
    const all = lines.flatMap((l) => (NOT_TOTAL.test(deaccent(l).toLowerCase()) ? [] : amountsIn(fixDigits(l))));
    if (all.length) { res.amount = Math.max(...all); res.confidence.amount = 0.4; }
  }

  // --- date : la première date plausible
  const dates = findDates(raw.replace(/[oO](?=\d)|(?<=\d)[oO]/g, '0'), today);
  if (dates.length) { res.date = dates[0].day; res.confidence.date = 0.9; }

  // --- commerçant : enseigne connue, sinon la 1re ligne « parlante » du haut du ticket
  const brand = brandOf(lines.slice(0, 12).join('\n')) || brandOf(raw);
  const titled = (l) => l.replace(/[^\p{L}\p{N}&'.\- ]/gu, '').trim().slice(0, 40).toLowerCase()
    .replace(/(^|[\s\-'])\p{L}/gu, (c) => c.toUpperCase()).replace(/\b(Du|De|Des|La|Le|Les|Et|L'|D')\b/g, (w) => w.toLowerCase())
    .replace(/^\p{L}/u, (c) => c.toUpperCase());
  const genericLine = brand && !brand.name && lines.slice(0, 12).find((l) => brand.re.test(deaccent(l).toUpperCase()));
  if (brand && brand.name) { res.merchant = brand.name; res.confidence.merchant = 0.9; }
  else if (genericLine) { res.merchant = titled(genericLine); res.confidence.merchant = 0.8; }
  else {
    for (const l of lines.slice(0, 8)) {
      const letters = (l.match(/[A-Za-zÀ-ÿ]/g) || []).length;
      if (letters < 3 || letters / l.length < 0.5) continue;
      if (JUNK_LINE.test(deaccent(l))) continue;
      if (/\d{5}/.test(l)) continue; // code postal / adresse
      res.merchant = titled(l);
      res.confidence.merchant = 0.5;
      break;
    }
  }
  res.category = (brand && brand.category) || guessCategory(raw);
  return res;
}

// ------------------------------------------------------------------ saisie sur une ligne
/**
 * « 12,50 Carrefour hier », « Pharmacie 8.90 12/11 », « 45€ Total - plein gazole », « boulangerie 4,20 lundi »
 * → { amount, date, merchant, label, category } (null si absent)
 */
export function parseLine(input, today = new Date()) {
  let s = ` ${String(input || '').trim()} `;
  const out = { amount: null, date: null, merchant: null, label: null, category: null };
  const low = () => deaccent(s).toLowerCase();

  // date
  const rel = [[/\s(aujourd'?hui|auj)\s/, 0], [/\savant[\s-]hier\s/, -2], [/\shier\s/, -1]];
  for (const [re, off] of rel) {
    const m = low().match(re);
    if (m) { const d = new Date(today); d.setDate(d.getDate() + off); out.date = dayKey(d); s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length - 1); break; }
  }
  if (!out.date) {
    const m = low().match(/\s(dimanche|lundi|mardi|mercredi|jeudi|vendredi|samedi)( dernier)?\s/);
    if (m) {
      const target = WEEKDAYS.indexOf(m[1]);
      const d = new Date(today);
      const back = (d.getDay() - target + 7) % 7;
      d.setDate(d.getDate() - back);
      out.date = dayKey(d);
      s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length - 1);
    }
  }
  if (!out.date) {
    for (const m of s.matchAll(/(?<=\s)(?:le\s)?(\d{1,2})([/.])(\d{1,2})(?:[/.](\d{2,4}))?(?=\s)/gi)) {
      if (m[2] === '.' && !m[4]) continue;            // « 8.90 » est un montant, pas une date
      const y = m[4] ? +m[4] : today.getFullYear();
      let d = validDate(y, +m[3], +m[1], today);
      if (!d && !m[4]) d = validDate(y - 1, +m[3], +m[1], today); // 28/12 saisi en janvier
      if (d) { out.date = d; s = `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`; break; }
    }
  }

  // montant : nombre avec décimales ou suivi de €, sinon un nombre seul
  let m = s.match(/\s(\d{1,5}(?:[,.]\d{1,2})?)\s?(€|eur(?:os?)?)\s|\s(\d{1,5}[,.]\d{1,2})\s|\s(\d{1,5})€(\d{2})?\s/i);
  if (m) {
    out.amount = m[1] ? num(m[1]) : m[3] ? num(m[3]) : num(`${m[4]}.${m[5] || '0'}`);
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length - 1);
  } else {
    m = s.match(/\s(\d{1,5})\s/);
    if (m) { out.amount = num(m[1]); s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length - 1); }
  }

  // reste : « commerçant - objet » ou « commerçant : objet », sinon tout en commerçant
  const rest = s.replace(/\s+/g, ' ').trim().replace(/^[-–:,]\s*|\s*[-–:,]$/g, '');
  if (rest) {
    const parts = rest.split(/\s+[-–:]\s+|\s*:\s+|\s*,\s+/);
    const brand = brandOf(parts[0]);
    out.merchant = brand && brand.name && !/\s/.test(parts[0].trim()) ? brand.name : parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
    if (parts.length > 1) out.label = parts.slice(1).join(' · ');
  }
  out.category = guessCategory(rest);
  if (out.amount != null) out.amount = Math.round(out.amount * 100) / 100;
  return out;
}

export const fmtEUR = (v) => (v == null ? '' : Number(v).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' }));
