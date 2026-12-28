'use strict';
/*
 * Prévision des prochaines règles sous forme de probabilités par jour.
 *
 * On part d'un a priori (durée habituelle réglée dans le profil, variabilité courante dans la population) que les
 * cycles notés remplacent peu à peu. Les cycles récents pèsent plus lourd, sans qu'un seul cycle atypique
 * fasse sauter la date. Le calcul se fait sur le logarithme des durées : un cycle s'allonge plus facilement
 * qu'il ne se raccourcit. Avec peu de cycles ou des cycles irréguliers, la fourchette est large ; elle se
 * resserre toute seule quand l'historique est régulier.
 *
 * Variabilité d'une même personne : écart-type moyen de 2,6 j (Bull et al. 2019, npj Digital Medicine)
 * à environ 4 j (Li et al. 2023, Apple Women's Health Study).
 */
const PRIOR_WEIGHT = 0.5;   // poids de la durée habituelle, en « nombre de cycles »
const PRIOR_SPREAD = 0.11;  // variabilité de départ : ± 11 %, environ 3 jours
const PRIOR_DF = 3;         // confiance dans cette variabilité, en « nombre de cycles »
const DECAY = 0.88;         // chaque cycle plus ancien pèse 12 % de moins
const MAX_CYCLES = 12;
const MIN_LEN = 15; const MAX_LEN = 75;

/**
 * Probabilité de chaque durée du cycle en cours.
 * @param {number[]} lengths cycles passés, du plus ancien au plus récent
 * @param {number} usual durée habituelle (jours)
 * @returns {Map<number, number>} durée → probabilité (somme = 1)
 */
function lengthDistribution(lengths, usual) {
  const xs = lengths.slice(-MAX_CYCLES).map(Math.log);
  const ws = xs.map((_, i) => DECAY ** (xs.length - 1 - i));
  const n = ws.reduce((s, w) => s + w, 0);
  const sum = xs.reduce((s, x, i) => s + ws[i] * x, 0);
  const center = (PRIOR_WEIGHT * Math.log(usual) + sum) / (PRIOR_WEIGHT + n);
  const mean = n ? sum / n : center;
  const squares = xs.reduce((s, x, i) => s + ws[i] * (x - mean) ** 2, 0);
  const df = PRIOR_DF + n;
  const variance = ((PRIOR_DF * PRIOR_SPREAD ** 2 + squares) / df) * (1 + 1 / (PRIOR_WEIGHT + n));
  // loi de Student : garde une vraie place aux cycles inhabituels tant qu'il y a peu de recul
  const dist = new Map();
  for (let len = MIN_LEN; len <= MAX_LEN; len++) {
    const z2 = (Math.log(len) - center) ** 2 / variance;
    dist.set(len, (1 + z2 / df) ** (-(df + 1) / 2) / len);
  }
  return normalize(dist);
}

function normalize(dist) {
  const total = [...dist.values()].reduce((s, p) => s + p, 0);
  return new Map([...dist].map(([k, p]) => [k, p / total]));
}

/** Loi sachant que les règles ne sont pas arrivées avant le jour `elapsed` (jours écoulés depuis les dernières). */
function notBefore(dist, elapsed) {
  const rest = new Map([...dist].filter(([len]) => len >= elapsed));
  return rest.size ? normalize(rest) : rest;
}

const median = (dist) => {
  let cum = 0;
  for (const [len, p] of dist) { cum += p; if (cum >= 0.5) return len; }
  return null;
};

/** Plus petite suite de jours qui atteint la probabilité voulue. */
function range(dist, target) {
  const days = [...dist];
  let best = null;
  for (let i = 0; i < days.length; i++) {
    let p = 0;
    for (let j = i; j < days.length; j++) {
      p += days[j][1];
      if (p < target) continue;
      if (!best || j - i < best.span || (j - i === best.span && p > best.p)) best = { from: days[i][0], to: days[j][0], p, span: j - i };
      break;
    }
  }
  return best && { from: best.from, to: best.to, p: best.p };
}

module.exports = { lengthDistribution, notBefore, median, range };
