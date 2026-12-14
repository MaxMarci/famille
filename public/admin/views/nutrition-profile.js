// 📝 Profil et enquête alimentaire → objectifs
import { api, el, esc, modal, toast, todayKey } from '../core.js';
import { fmt } from './nutrition-add.js';

const Q = [
  ['diet', 'Votre alimentation', [['omnivore', 'Je mange de tout'], ['pescetarien', 'Poisson, pas de viande'], ['vegetarien', 'Végétarien'], ['vegan', 'Végan']]],
  ['breakfast', 'Petit-déjeuner', [['toujours', 'Presque toujours'], ['parfois', 'Parfois'], ['jamais', 'Jamais']]],
  ['vegetables', 'Portions de fruits et légumes par jour', [['0-1', '0 à 1'], ['2-3', '2 à 3'], ['4-5', '4 ou plus']]],
  ['fish', 'Poisson par semaine', [['0', 'Jamais'], ['1', '1 fois'], ['2+', '2 fois ou plus']]],
  ['legumes', 'Légumes secs par semaine', [['0', 'Jamais'], ['1', '1 fois'], ['2+', '2 fois ou plus']]],
  ['sugary', 'Boissons sucrées', [['jamais', 'Jamais'], ['parfois', 'Parfois'], ['souvent', 'Tous les jours']]],
  ['processed', 'Plats préparés, fast-food', [['rare', 'Rarement'], ['parfois', '1 à 2 fois / sem.'], ['souvent', 'Plus souvent']]],
  ['snacking', 'Grignotage entre les repas', [['rare', 'Rarement'], ['parfois', 'Parfois'], ['souvent', 'Souvent']]],
];

/** Ouvre le questionnaire ; renvoie le nouvel état après enregistrement, sinon null. */
export async function editProfile(state) {
  const p = state.profile || { ...state.prefill, activity: 'leger', goal: 'maintenir', pace: 0.25, special: '', survey: {} };
  const s = p.survey || {};
  const opts = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('');
  const body = el(`<div class="stack nut-profile">
    <p class="muted small" style="margin:0">🔒 Ces informations et votre journal ne sont visibles que depuis votre compte.</p>
    <h3>1 · Vous</h3>
    <div class="grid nut-2">
      <label class="field">Sexe (pour la formule)<select data-k="sex">${opts([['', 'Choisir…'], ['h', 'Homme'], ['f', 'Femme']], p.sex)}</select></label>
      <label class="field">Date de naissance<input type="date" data-k="birthdate" value="${esc(p.birthdate || '')}" max="${todayKey()}"></label>
      <label class="field">Taille (cm)<input type="number" inputmode="numeric" data-k="height_cm" value="${p.height_cm || ''}"></label>
      <label class="field">Poids actuel (kg)<input type="number" inputmode="decimal" step="0.1" data-k="weight_kg" value="${p.weight_kg || ''}"></label>
    </div>
    <label class="field" data-f-only>Situation<select data-k="special">${opts([['', 'Rien de particulier'], ['grossesse', 'Enceinte'], ['allaitement', 'J\'allaite'], ['medical', 'Suivi médical lié à l\'alimentation']], p.special)}</select></label>

    <h3>2 · Votre objectif</h3>
    <label class="field">Activité habituelle<select data-k="activity">${opts(state.activities.map((a) => [a.id, a.label]), p.activity)}</select></label>
    <label class="field">Je souhaite<select data-k="goal">${opts([['perdre', 'Perdre du poids en douceur'], ['maintenir', 'Maintenir mon poids'], ['muscle', 'Prendre du muscle']], p.goal)}</select></label>
    <div class="grid nut-2" data-lose>
      <label class="field">Poids visé (kg)<input type="number" inputmode="decimal" step="0.5" data-k="target_kg" value="${p.target_kg || ''}"></label>
      <label class="field">Rythme<select data-k="pace">${opts([[0.25, '250 g / sem.'], [0.5, '500 g / sem.']], p.pace)}</select></label>
    </div>
    <label class="nut-check"><input type="checkbox" data-k="add_sport" ${p.add_sport ? 'checked' : ''}> Ajouter à mon budget les calories d'une séance notée dans « Mon suivi »</label>

    <h3>3 · Vos habitudes</h3>
    <div class="grid nut-2">${Q.map(([k, label, list]) => `<label class="field">${label}<select data-s="${k}">${opts(list, s[k] || (k === 'fish' || k === 'legumes' ? '1' : k === 'vegetables' ? '2-3' : list[k === 'diet' || k === 'breakfast' ? 0 : 1][0]))}</select></label>`).join('')}</div>

    <details><summary class="small"><b>Objectifs manuels</b> (diététicien, médecin…)</summary>
      <div class="grid nut-2" style="margin-top:8px">
        <label class="field">Calories / jour<input type="number" inputmode="numeric" step="10" data-k="kcal_manual" value="${p.kcal_manual || ''}" placeholder="automatique"></label>
        <label class="field">Eau (ml / jour)<input type="number" inputmode="numeric" step="100" data-k="water_manual" value="${p.water_manual || ''}" placeholder="automatique"></label>
      </div></details>
    <div class="nut-result" data-result></div>
  </div>`);

  const read = () => {
    const out = { survey: {} };
    body.querySelectorAll('[data-k]').forEach((i) => { out[i.dataset.k] = i.type === 'checkbox' ? i.checked : i.value; });
    body.querySelectorAll('[data-s]').forEach((i) => { out.survey[i.dataset.s] = i.value; });
    return out;
  };
  const toggle = () => {
    body.querySelector('[data-lose]').classList.toggle('hidden', body.querySelector('[data-k="goal"]').value !== 'perdre');
    const sex = body.querySelector('[data-k="sex"]').value;
    body.querySelector('[data-f-only] option[value="grossesse"]').hidden = sex === 'h';
    body.querySelector('[data-f-only] option[value="allaitement"]').hidden = sex === 'h';
  };
  let timer = null; let seq = 0;
  const preview = () => {
    toggle();
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++seq;
      const v = read();
      const box = body.querySelector('[data-result]');
      if (!v.sex || !v.birthdate || !v.height_cm || !v.weight_kg) { box.innerHTML = '<p class="muted small">Complétez la partie 1 pour voir votre objectif.</p>'; return; }
      try {
        const t = await api('POST', '/nutrition/profile/preview', v);
        if (mine !== seq) return;
        box.innerHTML = `<div class="kcal"><b>${fmt(t.kcal)}</b> kcal / jour</div>
          <div class="small">💪 ${t.protein} g protéines · 🌾 ${t.carbs} g glucides · 🫒 ${t.fat} g lipides · 💧 ${fmt(t.water / 1000, 1)} L</div>
          <div class="small muted">Dépense estimée : ${fmt(t.tdee)} kcal (repos : ${fmt(t.bmr)}) · IMC ${fmt(t.bmi, 1)}${t.weeks ? ` · objectif dans environ ${t.weeks} semaines` : ''}</div>
          ${t.notes.map((n) => `<div class="small warn-txt">${esc(n)}</div>`).join('')}
          <div class="small muted">Estimation indicative (formule de Mifflin-St Jeor), pas un avis médical.</div>`;
      } catch (e) { if (mine === seq) box.innerHTML = `<p class="small warn-txt">${esc(e.message)}</p>`; }
    }, 300);
  };
  body.addEventListener('input', preview);
  body.addEventListener('change', preview);
  preview();

  let result = null;
  await modal({ title: '📝 Mon profil nutrition', body, actions: [{ label: 'Annuler', value: null }, { label: 'Enregistrer', cls: 'primary', onClick: async () => {
    result = await api('PUT', '/nutrition/profile', read());
    toast('Objectifs enregistrés');
  } }] });
  return result;
}
