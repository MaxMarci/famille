# 🏡 Organisation familiale

Appli web + PWA pour alléger la charge mentale de la famille : emploi du temps type, tâches en Kanban,
agendas Google, écran tablette pour la maison et rappels sur smartphone.

| Partie | Adresse | Accès |
|---|---|---|
| Administration (PWA) | `https://famille.chezmarci.fr/` | Connexion Google (2 comptes autorisés) |
| Écran de la maison | `https://famille.chezmarci.fr/display` | Mot de passe `DISPLAY_PASSWORD` |

## Ergonomie sur smartphone 📱

- **Barre du bas** : *Jour*, 4 raccourcis au choix et *Plus*. Choix : *Plus* → « Choisir mes raccourcis », gardé sur chaque téléphone.
  Par défaut : Tâches, Courses, Dépenses, Santé. *Plus* donne accès à toutes les autres pages et à la déconnexion.
- **Bouton retour** : ferme la fiche ouverte. Une tâche ou une routine modifiée demande confirmation avant d'être abandonnée.
- **Tâches** : un onglet par colonne, rond à toucher pour terminer (avec « Annuler »), « Commencer » pour passer en cours.
- **Aujourd'hui** : créneaux passés repliés, données rafraîchies au retour dans l'appli.
- Règles communes : `public/admin/mobile.css` (chargé en dernier).

## Nutrition 🥗 (journal alimentaire)

- **Accès** : onglet *Nutri*, encart sur *Aujourd'hui*, raccourcis de l'icône (appui long : « Ajouter un aliment », « Scanner un produit »).
- **Privé** : chaque parent ne voit que son profil, son journal et ses pesées. Pas de suivi pour les enfants.
- **Profil et questionnaire** → objectif calories (Mifflin-St Jeor), protéines, glucides, lipides, fibres, eau.
  Garde-fous : minimum 1500 kcal (homme) / 1200 kcal (femme), déficit limité à 20 %, aucun déficit si IMC bas,
  grossesse, allaitement ou suivi médical. Objectifs saisissables à la main.
- **Journal** : 4 repas, jauge, eau, reprise du repas de la veille, saisie rapide, export CSV.
- **Plats composés** : « 🍲 Composer un plat », ou « Enregistrer comme plat » sous un repas noté. Communs aux deux parents.
- **Saisie** : vos habituels dès la 1re lettre, puis la base, puis Open Food Facts automatiquement (3 lettres, 1 s de pause).
- **Photo du plat** (facultatif) : ajoutez `GEMINI_API_KEY=…` dans `.env` (modèle : `GEMINI_MODEL`, par défaut
  `gemini-3.8-flash`). La photo réduite est envoyée à Google Gemini et n'est pas enregistrée ; l'IA propose les aliments
  et les poids, rapprochés de la base, à corriger avant l'ajout. Les conditions de l'API Gemini demandent l'offre
  payante pour une appli utilisée en Europe.
- **Aliments** : table Ciqual 2025 de l'Anses (3 403 aliments, Licence Ouverte, `server/ciqual.json`), vos aliments,
  et [Open Food Facts](https://fr.openfoodfacts.org) (ODbL) pour les codes-barres et les marques.
  Le serveur doit pouvoir joindre `world.openfoodfacts.org` ; les codes scannés et les mots cherchés en ligne y sont envoyés.
- **Scanner** : caméra (HTTPS obligatoire), ou photo, ou saisie des chiffres. Détection native sur Android, `zxing-wasm` sinon.
- Indépendant du module *Repas*. Outil de suivi, pas un avis médical.

Mise à jour : `git pull && docker compose up -d --build` (tables créées et Ciqual importée au démarrage).

## Fonctionnalités

**Administration** (desktop + smartphone, installable)
- **Aujourd'hui** : programme du jour et de demain, tâches urgentes, filtre par membre.
- **Planning** : semaine type par jour, routines + événements Google + échéances. Vacances et jours fériés surlignés.
- **Routines** : récurrences *tous les jours*, *certains jours*, *une semaine sur 2*, *1er et 3e lundi du mois*,
  *dernier vendredi*, *le 15 du mois*, *tous les N jours*, *une fois*. Option « période scolaire uniquement ».
- **Tâches (Kanban)** : À faire / En cours / Terminé en glisser-déposer, échéance, priorité, check-list,
  récurrence (une tâche récurrente terminée recrée automatiquement la suivante).
- **Agendas Google** : chaque parent connecte son compte (lecture seule), choix des agendas, couleur et membre associé.
  Synchro toutes les 15 min (60 jours à venir).
- **Notifications push** : rappel à l'heure ou X min avant, récap du matin à 7h. Chaque parent reçoit ses rappels et ceux des enfants.
- **Vacances scolaires** : import automatique (académie de Clermont-Ferrand) + périodes manuelles. Jours fériés calculés.
- **Santé 🌡️** (ex-appli *Sick*) : suivi de la fièvre et des prises de médicaments de chaque membre.
  - Cartes par membre : dernière température (code couleur), tendance ↗↘, mini-courbe 48 h, « prochaine prise possible dès HH:MM ».
  - Fiche membre : graphique 24 h / 3 j / 7 j / 30 j (température + prises en repères colorés), stats, historique modifiable, export CSV.
  - Saisie rapide (boutons ±0,1 avec appui long, curseur, méthode mémorisée) ; prise de médicament avec dose reprise de la dernière fois,
    pré-remplissage du poids pour les pipettes dose-poids et **alerte si l'intervalle minimum n'est pas respecté**.
  - Temps réel : quand Marion saisit une prise, ton téléphone se met à jour tout seul. Saisies hors ligne mises en file d'attente.
  - Notifications : « Paracétamol à nouveau possible » et « Reprendre la température » (si ≥ 38 °C, délai réglable), silencieuses la nuit.
  - Bandeau sur la page *Aujourd'hui* et sur l'écran de la maison tant que quelqu'un est malade (24 h après la dernière saisie).

- **Traitements 💊** (Santé → Traitements) : traitements au long cours ou sur N jours (Levothyrox tous les matins,
  antibiotique 7 jours, vitamine D le dimanche…), une ou plusieurs heures de prise, certains jours, consigne (« à jeun »).
  - Liste du jour avec « ✅ Pris » (heure et qui l'a coché), « ⏰ reporter 15 min / 1 h », « ⏭️ passer » ; demain en aperçu.
  - Rappel push à l'heure sur le téléphone de la personne (les deux parents pour un enfant), avec les boutons
    **✅ Pris** et **⏰ Dans 15 min** directement dans la notification (Android). Relance réglable si rien n'est coché.
  - Stock (prises restantes, décompté à chaque prise) : quand il reste N jours, tâche **« Pharmacie »** dans le Kanban + notification.
    Ordonnance valable jusqu'au… : 3 semaines avant, tâche **« RDV médecin »**.
  - Observance : pastilles des 14 derniers jours et % sur 30 jours. Encart « prises à faire » sur la page *Aujourd'hui*.
- **Cycle 🌸** (Santé → Cycle, activable par personne) : « 🩸 Règles commencées » en une touche, intensité du jour,
  symptômes et note, calendrier du mois (règles, prévisions, fenêtre de fertilité estimée en option).
  - **Prévision en fourchette** : dates à 8 chances sur 10 et à 1 chance sur 2, probabilité jour par jour, recalculée chaque jour.
    Jusqu'à 12 cycles pris en compte, les plus récents pèsent plus ; un cycle atypique décale peu la date mais élargit la fourchette
    (`server/cycle-forecast.js`). « Retard » n'apparaît qu'une fois la fourchette dépassée.
  - « 📅 Ajouter d'anciennes règles » : recopier d'un coup l'historique d'une autre appli. Historique des cycles, symptômes fréquents.
  - Notifications **uniquement sur le téléphone de la personne** : 2 jours avant, et « Tes règles ont commencé ? » en cas de retard
    (bouton « 🩸 Oui » dans la notification).
  - **Bilan du soir 📝** (désactivable, heure réglable dans Cycle → ⚙️ Réglages) : une notification chaque soir sur le téléphone
    de la personne propose de noter en une touche par critère son énergie, son moral, son alimentation, son sommeil, son stress
    et ses douleurs (1 à 5), l'activité physique, les symptômes et une note. Hors règles, il demande aussi s'il y a des pertes
    (type, abondance et signes en option) : historique par jour du cycle, sans effet sur les prévisions. Bouton « ⏰ Dans 1 h » ; pas de rappel si c'est déjà fait.
    Graphiques : moyennes des 7 derniers jours avec tendance, courbe sur 30 j / 3 mois / 6 mois (règles en fond rose, moyenne
    glissante), tableau des moyennes **selon la phase du cycle** (règles, après, mi-cycle, avant les règles) et phrases
    « tendances » quand un écart net apparaît. Export CSV jour par jour (règles, jour du cycle, notes, symptômes).
  - **Visible par** les deux parents, ou par elle seule (seule la personne peut rendre son suivi privé). Rien sur l'écran de la maison.
  - **Repas** : pendant les règles (en cours ou prévues), les plats 💪 *riches en fer* sont favorisés par 🎲 et « Compléter la semaine »,
    avec un bandeau et une pastille 💪 sur les jours concernés (sans prénom si le suivi est privé).
  - Prévisions indicatives : ce n'est ni un moyen de contraception ni un avis médical.

- **Croissance 📏** (dans Santé) : poids, taille et IMC avec courbes, évolution (« +3,5 cm en 7 mois »), âge à chaque mesure.
  Activé par défaut pour les enfants, désactivé pour les parents (Santé → Médicaments & réglages, ou Réglages → membre).
  Le dernier poids saisi met à jour le poids utilisé pour les pipettes dose-poids. Chez l'enfant, l'IMC n'est pas
  qualifié (il s'interprète avec les courbes de corpulence du carnet de santé) ; chez l'adulte, repères OMS.
- **Repas 🍽️** (module facultatif, masquable du menu : Repas → ⚙️)
  - **Semaine** : midi / soir jour par jour (jours à prévoir réglables, ex. pas de midi en semaine = cantine),
    navigation vers les semaines suivantes pour anticiper. 🎲 *appui court* = nouvelle idée (avec « Annuler »),
    *appui long* = liste d'idées. « ✨ Compléter la semaine » remplit les cases vides en variant les protéines.
  - **Composition modifiable** : sur chaque puce protéine / féculent / légume, *appui court* = au suivant
    (rotation : favoris et placard d'abord, légumes de saison), *appui long* = choisir dans une grille.
  - Raccourcis : 🍱 Restes, 🏫 Cantine, 🍴 Dehors, 👵 Famille, 🧺 Pique-nique, 🍕 Plateau, 🥡 À emporter, ✏️ Texte libre ; nombre de personnes, note.
  - **Idées** : recherche + filtres viande / volaille / poisson / œufs / légumineuses / végé / sans protéine,
    15-30-45 min, pas prise de tête, healthy, de saison, favoris, « avec ce que j'ai ». Liste des produits de saison du mois.
  - **Modèles** : enregistrer une semaine type et l'appliquer (compléter ou remplacer).
  - **Courses** : génération depuis les menus (quantités × personnes, moins le placard) avec aperçu modifiable,
    ajout rapide (« pâtes 500 g »), rangement par rayon, cochage synchronisé en direct entre les 2 téléphones,
    partage par SMS, « Ranger au placard » en fin de courses.
    - **Plusieurs listes nommées** (« Courses », « Anniversaire Eline », « Pharmacie »…) en haut de la page : un appui pour changer
      de liste, un appui sur la liste ouverte pour la renommer, la régler ou la supprimer.
    - **Par magasin** : Carrefour et Grand Frais au départ, ⚙️ pour en ajouter ou les régler. Chaque article va dans le magasin de son rayon
      (fruits et légumes → Grand Frais, le reste → Carrefour), ou dans le dernier choisi à la main pour cet article. « Tout » montre la liste
      découpée par magasin ; un onglet n'affiche que le magasin où l'on se trouve, et « Ranger au placard » ne vide que celui-là.
      La pastille à droite d'un article le change de magasin. Une liste peut aussi se passer de magasins.
  - **Placard** : frigo / congélateur / placard, quantités, date limite (⚠️ bientôt périmé), « À racheter ».
  - Catalogue de **~260 plats** et **~210 aliments** (saisons France, rayons, portions), tout modifiable, + vos plats :
    asiatique (bò bún, pad thaï, ramen, curry thaï, porc au caramel…), plateaux TV, soupes et veloutés, quiches, gratins,
    farcis, wraps / galettes de maïs / tartines, salades repas, terroir auvergnat (truffade, aligot, potée, petit salé du Puy)…
  - **Envie de…** : 21 collections (📺 Plateau TV, 🤲 Avec les doigts, 🥢 Asiatique, 🌍 Tour du monde, 🛋️ Réconfortant,
    🌿 Léger, 🥣 Soupes, 🥧 Quiches & tartes, 🧀 Gratins, 🥗 Salades repas, 🌯 Galettes, wraps & tartines, 🤖 Thermomix,
    ♨️ Au four, 🍲 Une seule casserole, 📦 Se congèle bien, 🧹 Vide-frigo, 🧒 Les enfants adorent, 💪 Riche en fer,
    🥂 Apéro dînatoire, 🧺 Pique-nique, 🏔️ Terroir auvergnat). Filtre dans *Idées*, choix en un geste dans la fiche d'un repas
    (« Envie de… → Soupes » propose une soupe de saison), filtre dans *Choisir un plat* et le catalogue, cases dans chaque plat.
    La recherche trouve aussi les collections et les ingrédients secondaires (« burrata », « plateau »).
  - Astuces Thermomix et rappels (« dessaler la morue la veille ») dans les notes des plats, affichées dans la fiche du repas.
  - Réglages : afficher les repas sur l'écran de la maison (« Ce midi / Ce soir / Demain midi ») et/ou dans le planning.
- **Mon suivi 💪** (menu → *Mon suivi*) : pas, séance de sport du jour, temps passé dehors et consommation d'alcool, par personne.
  - **Pas** : anneau de progression vers l'objectif (8 000 par défaut), barres sur 7 ou 30 jours, moyenne et jours à l'objectif.
    **Import automatique** depuis le téléphone (voir « Import automatique des pas ») ou saisie à la main — une saisie à la main n'est jamais écrasée.
    Notification 🎉 quand l'objectif est atteint.
  - **Séance de sport** : « 🏁 Valider la séance » en une touche (+ type et durée facultatifs), semaine en pastilles,
    objectif de séances par semaine, série de semaines réussies.
  - **Alcool** (adultes) : compteur ± en unités (verre standard = 10 g d'alcool pur), boutons 🍺 demi / pinte, 🍷 vin, 🥂, 🥃, 🍹…
    et calculateur volume + degré ; « 🚫 Rien aujourd'hui » ; total de la semaine, jours sans, repères réglables
    (Santé publique France : 2 verres/jour, 10/semaine, des jours sans). Option **🔒 Visible par moi seul·e** (seule la personne peut l'activer).
    Rien sur l'écran de la maison.
  - **Temps dehors 🌳** (toute la famille) : « ＋ Ajouter » note une sortie pour **plusieurs personnes à la fois** (durée, lieu facultatif) ;
    les sorties d'une journée s'additionnent. Objectif quotidien réglable par personne (1 h par défaut).
  - **Sondage quotidien 🌳** (19 h 30 par défaut, réglable ou désactivable dans ⚙️) : notification aux deux parents tant qu'un membre
    n'a rien de noté, avec les boutons **🌳 1 h pour tous** et **🏠 Pas sortis** (seulement pour ceux qui manquent). L'ouvrir affiche le
    questionnaire, une réponse par personne ; un bandeau le rappelle sur la page *Aujourd'hui*.
  - Navigation jour par jour pour rattraper un oubli ; mise à jour en direct entre les téléphones.
  - Rappel du soir (21 h 30 par défaut) **seulement si rien n'est noté**, avec les boutons **✅ Séance faite** et **🚫 Rien bu**
    dans la notification ; bilan de la semaine le dimanche à 20 h. Encart « Mon suivi » sur la page *Aujourd'hui*.
  - Activé par défaut pour les parents ; pour les enfants, seul le temps dehors l'est (pas et sport activables) dans ⚙️ Réglages du suivi.
- **Notifications 🔔** (menu → *Notifications*, ou ☰ Plus sur téléphone) : chaque parent règle ce qu'il reçoit
  (et peut régler celles de l'autre depuis le sélecteur en haut de la page).
  - **21 types activables un par un**, rangés par thème, avec un bouton 🧪 pour recevoir un exemple et « Tout couper / Tout activer » par thème.
  - **Entre parents** (jamais envoyé à celui qui agit) : 💊 médicament donné (avec l'heure de la prochaine prise possible),
    🌡️ température prise (toutes / dès 37,5 °C / seulement la fièvre), ✅ traitement coché, 🛒 liste de courses modifiée
    (regroupée : une seule notification après une série d'ajouts ; option ajouts seulement ou tout), 🧾 courses terminées,
    📋 nouvelle tâche (les miennes / la famille / toutes), 🎉 tâche terminée, 🍽️ menus modifiés, 💬 message publié sur l'écran.
    Une température ou une prise saisie après coup (plus de 3 h avant) ne prévient pas.
  - **Personnes suivies** : rappels et alertes santé reçus pour ces personnes (par défaut : moi + les enfants).
  - **Heures calmes** (22 h 30 – 6 h 30 par défaut) avec exceptions : rappels programmés (routines, tâches, traitements) et/ou alertes santé.
  - **Pause** 1 h / 3 h / jusqu'à demain matin.
  - **Appareils** de chaque compte (retirer un vieux téléphone) et **historique** sur 30 jours : envoyée, retenue (heures calmes, pause),
    aucun appareil, échec d'envoi — pratique pour comprendre pourquoi une notification n'est pas arrivée.
  - L'heure du programme du matin et le délai « reprendre la température » restent communs à toute la famille.
- **Dépenses 💳** (menu → *Dépenses*) : suivi des tickets de CB et de caisse, pour faire les comptes.
  - **📷 Scanner un ticket** : photo (appareil photo ou galerie) → lecture automatique (OCR *tesseract*, en français, sur le serveur) du
    **montant** (ligne « TOTAL / À PAYER / MONTANT », pas le sous-total ni la TVA), de la **date** et du **commerçant** (≈ 80 enseignes
    reconnues + catégorie). Les champs lus sont surlignés pour vérification ; la photo est gardée et consultable (📎).
  - **Saisie en une ligne** : « 12,50 Carrefour hier », « Pharmacie 8,90 12/11 », « Kiabi 39,99 : pantalon Eline samedi »,
    « 45 Total - plein gazole » (aujourd'hui / hier / avant-hier / jour de la semaine / jj/mm), avec aperçu avant d'ajouter.
    **Plusieurs tickets d'un coup** : une ligne par ticket.
  - Fiche détaillée : montant, date, commerçant (autocomplétion), objet, catégorie (mémorisée par commerçant), payé par Papa / Maman / commun,
    moyen (CB, espèces, chèque…), note.
  - **Pointage** : onglets *À pointer* (total et répartition par payeur) / *Pointées* (par mois). Rond à cocher sur chaque ligne avec
    « Annuler », **sélection multiple** avec total, ou « Tout pointer » sur la liste filtrée. Recherche, filtres catégorie / payeur, **export CSV** (Excel).
  - Mise à jour en direct entre les téléphones ; notification « 💳 dépense ajoutée » entre parents (désactivée par défaut).
  - Raccourci d'icône Android « Scanner un ticket ».
- **Comptes 🏦** (menu → *Comptes*) : tableau de bord des classeurs Google Drive « Compte joint AAAA » et « Suivi Livrets AAAA », **en lecture seule**.
  - **Le mois** : reste à dépenser, solde, charges à venir, une jauge par ligne de budget (toucher une jauge = détail des dépenses),
    ressources, dépenses fixes, dettes et épargne. Signale les erreurs de saisie (date illisible, dépense hors budget, total qui ne tombe pas juste).
  - **Livrets** : soldes, mouvements, enveloppes de l'année.
  - **Bilans** personnalisables : période, rubrique, lignes, présentation (par ligne, mois ou commerçant), comparaison avec la période précédente.
  - Relu toutes les 15 min. Un nouveau mois apparaît dès que son onglet existe ; une nouvelle année, dès que son fichier est partagé.
  - Visible des deux parents seulement, jamais sur l'écran de la tablette.
- **Menu** : 🛒 **Courses** (avec le nombre d'articles restant à acheter) et 💪 **Mon suivi** sont en accès direct.
  Sur téléphone, la barre du bas devient *Jour · Tâches · Courses · Dépenses · Suivi · Santé · ☰ Plus* ; Planning, Repas, Agendas, Écran
  et Réglages sont sous **☰ Plus**. Appui long sur l'icône de l'appli (Android) : raccourcis *Courses* et *Suivi*.

**Écran de la maison** (vieille tablette, JS ES5)
- Repas du jour : « Ce midi 🍝 Pâtes bolognaise · Ce soir 🥧 Quiche » (réglable dans Repas → ⚙️).
- Bandeau santé discret : « 🧒 Sélène · 🌡️ 38,6° · 💊 Paracétamol dès 20:15 » (désactivable dans Santé → Médicaments & réglages).
- Fond doux et foncé qui change selon le moment de la journée.
- « Maintenant » en très grand avec illustration, barre de progression, avatars ; « Ensuite » ; programme de demain le soir.
- Les enfants **touchent une carte pour la cocher** ✅ (avec pluie d'étoiles ⭐).
- Météo de Lezoux avec conseil (« Prends ton parapluie ☂️ »), messages libres (« Mamie vient samedi 🎉 »).
- Mode nuit (horloge seule, très sombre) et maintien de l'écran allumé.

## Installation sur le Tiny-Server

```bash
git clone … ~/famille   # ou copier le dossier
cd ~/famille
cp .env.example .env && nano .env      # voir ci-dessous
mkdir -p data && sudo chown 1000:1000 data
docker compose up -d --build
docker compose logs -f
```

Le conteneur écoute sur le port hôte **18437** (modifiable dans `docker-compose.yml`).

### Caddy (Raspberry Pi)

```caddy
famille.chezmarci.fr {
    reverse_proxy <IP-du-Tiny-Server>:18437
}
```

HTTPS est **obligatoire** pour la connexion Google, l'installation PWA et les notifications.

### Google Cloud (une seule fois)

1. <https://console.cloud.google.com> → nouveau projet « Famille ».
2. **API et services → Bibliothèque** : activer **Google Calendar API**.
3. **Écran de consentement OAuth** : type *Externe*, ajouter les 2 adresses en utilisateurs test,
   scopes `openid`, `email`, `profile`, `.../auth/calendar.readonly`.
   ⚠️ Puis **« Publier l'application »** (statut *En production*) : en mode *Test*, Google révoque l'accès
   à l'agenda au bout de 7 jours. Pas besoin de validation Google pour un usage familial (un avertissement s'affiche à la 1re connexion, cliquer « Continuer »).
4. **Identifiants → Créer un ID client OAuth** → *Application Web*
   - Origine JavaScript : `https://famille.chezmarci.fr`
   - URI de redirection : `https://famille.chezmarci.fr/auth/google/callback`
5. Reporter l'ID et le secret dans `.env`.

### Comptes : accès aux classeurs Google Drive (une seule fois)

L'appli utilise un *compte de service* Google : une adresse technique qui ne voit que les fichiers partagés avec elle.
Le guide est aussi dans l'appli, page **Comptes**.

1. Dans le projet Google Cloud, activer **Google Drive API**.
2. **IAM et administration → Comptes de service** : en créer un (« famille-comptes »), sans rôle.
3. L'ouvrir → **Clés → Ajouter une clé → JSON**, puis importer ce fichier dans **Comptes** et supprimer le téléchargement.
4. Dans Google Drive, partager les classeurs avec l'adresse affichée, en **Lecteur**.

Les noms doivent rester « Compte joint AAAA » et « Suivi Livrets AAAA », et les onglets porter le nom du mois. Les titres des blocs
(« Dépenses variables », « TOTAL E »…) servent de repères ; les lignes peuvent bouger librement.
La clé est dans `data/google-service-account.json` : elle fait partie de la sauvegarde de `data/`, à garder privée.

### Variables `.env`

| Variable | Rôle |
|---|---|
| `PUBLIC_URL` | URL publique HTTPS |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | OAuth Google |
| `ALLOWED_EMAILS` | comptes autorisés (1er → Papa, 2e → Maman) |
| `SESSION_SECRET` | `openssl rand -hex 32` |
| `DISPLAY_PASSWORD` | mot de passe de l'écran (le changer déconnecte les tablettes) |
| `VAPID_SUBJECT` | contact pour les notifications push |
| `LATITUDE` / `LONGITUDE` | météo (Lezoux par défaut) |
| `HOLIDAY_LOCATION` | académie pour les vacances (Clermont-Ferrand) |

### Reprise des données de l'ancienne appli Sick

Sick et Famille utilisaient le même port (18437) : arrêter Sick avant de démarrer la nouvelle version.

```bash
cd ~/sick-app && docker compose down                     # arrête Sick (ses données restent dans ./data/sick.db)
cp ~/sick-app/data/sick.db ~/famille/data/sick.db
cd ~/famille && docker compose up -d --build

# simulation, puis import réel (relançable : pas de doublon)
docker compose exec famille node scripts/migrate-sick.js /app/data/sick.db --dry-run
docker compose exec famille node scripts/migrate-sick.js /app/data/sick.db
```

Les membres sont associés par prénom (accents ignorés : « Sèlene » = « Sélène »). Si un nom diffère,
ajouter `--map "Maxime=Papa,Marion=Maman"` (ou `--create` pour créer les membres manquants).
Poids et date de naissance sont recopiés, les médicaments ajoutés s'ils n'existent pas.

Caddy : remplacer le bloc `sick.chezmarci.fr` par une redirection vers le nouvel onglet :

```caddy
sick.chezmarci.fr {
    redir https://famille.chezmarci.fr/#/sante
}
```

Les téléphones peuvent désinstaller la PWA *Sick* : tout est dans l'appli *Famille*, onglet **Santé**.

## Mise à jour depuis la v8 (dépenses et tickets de caisse)

```bash
cd ~/famille   # remplacer les fichiers par ceux de la v9 en gardant data/ et .env
docker compose up -d --build       # l'image installe maintenant tesseract (≈ +40 Mo)
docker compose logs famille | grep -i tesseract   # rien = OCR disponible
```

Les photos des tickets sont rangées dans `data/receipts/AAAA/MM/` (comprises dans la sauvegarde du dossier `data/`).
Variable facultative : `OCR_LANG` (`fra` par défaut, `fra+eng` possible). Sans tesseract, le module fonctionne (photo jointe, saisie à la main).
Astuce photo : ticket bien à plat, cadré serré, sans contre-jour ; les facturettes CB très pâles se lisent moins bien.

## Mise à jour depuis la v7 (centre de notifications)

```bash
cd ~/famille   # remplacer les fichiers par ceux de la v8 en gardant data/ et .env
docker compose up -d --build
```

Rien à migrer : tout est activé comme avant, plus les nouvelles notifications entre parents (médicament, température, courses,
courses terminées, nouvelle tâche attribuée, message de l'écran). Les anciens réglages « Prévenir quand une nouvelle prise est possible »
et « Silence la nuit » du module Santé sont repris dans 🔔 Notifications (par compte). Rouvrir l'appli 1 ou 2 fois sur les téléphones
pour charger le service worker v8. Variable facultative : `NOTIF_GROUP_DELAY_MS` (délai de regroupement, 3 min par défaut).

## Mise à jour depuis la v6 (suivi pas / sport / alcool, Courses dans le menu)

```bash
cd ~/famille   # remplacer les fichiers par ceux de la v7 en gardant data/ et .env
docker compose up -d --build
```

Les tables du suivi sont créées au démarrage. Sur les téléphones, rouvrir l'appli une ou deux fois pour charger
le service worker v7 (boutons « ✅ Séance faite » / « 🚫 Rien bu ») ; réinstaller la PWA n'est utile que pour les raccourcis d'icône.
Vérifier dans Réglages que chaque compte Google est associé à son membre : c'est ce qui choisit « mon » suivi et le téléphone des rappels.

### Import automatique des pas

Google Fit n'accepte plus de nouvelles applications (API arrêtée en 2026) et la Google Health API exige un audit de sécurité Google ;
Zepp Life / Mi Fit n'a pas d'API. Les pas passent donc par **Health Connect** sur le téléphone Android, puis une petite appli
les envoie à l'appli Famille. Chaque personne a une adresse personnelle (Mon suivi → ⚙️ Réglages → *Import automatique des pas*) :

```
https://famille.chezmarci.fr/hook/pas/<jeton>
```

1. **Zepp Life** : Profil → Ajouter des comptes → Health Connect (ou Google Fit relié à Health Connect).
   **Mi Fitness** : Profil → Gestion des données tierces → Health Connect.
2. Au choix :
   - **Life Dashboard Companion** (open source, F-Droid) : envoi *Webhook* vers l'adresse — les totaux par jour (`daily_totals`) sont repris tels quels.
   - **Home Assistant** : appli compagnon → Capteurs → Health Connect → *Steps*, puis un `rest_command` déclenché par le capteur
     (exemple tout prêt dans les réglages du suivi).
   - **HTTP Shortcuts / Tasker** : `POST` JSON `{"steps": 8421}` (facultatif : `"date": "2026-11-23"`).
   - **iPhone** : Raccourcis → automatisation le soir → échantillons de santé *Pas* (somme du jour) → `POST` JSON.

Formats acceptés : nombre brut, `{"steps": n}`, `{"state": "n"}` (Home Assistant), `[{"date", "steps"}]`, `{"daily_totals": [...]}`,
enregistrements Health Connect `[{"count", "start_time", "uuid"}]` (additionnés par jour, sans doublon s'ils sont renvoyés).
`GET` sur l'adresse permet de vérifier qu'elle est valide. *Générer une nouvelle adresse* invalide l'ancienne. Caddy n'a rien à changer.

## Mise à jour depuis la v5 (bilan du soir dans le suivi du cycle)

```bash
cd ~/famille   # remplacer les fichiers par ceux de la v6 en gardant data/ et .env
docker compose up -d --build
```

La table des bilans est créée au démarrage, et le bilan du soir est **activé par défaut** (20:45) sur les profils de cycle existants.
Il part sur les téléphones liés au membre suivi (compte Google ↔ membre dans Réglages) : vérifier que le compte de Marion est associé
à « Maman » et que les notifications sont activées sur son téléphone. Rouvrir l'appli une ou deux fois pour charger le service worker v6
(bouton « ⏰ Dans 1 h »).

## Mise à jour depuis la v3 (catalogue enrichi, traitements, cycle)

```bash
cd ~/famille   # remplacer les fichiers par ceux de la v5 en gardant data/ et .env
docker compose up -d --build
docker compose logs famille | grep repas   # « [repas] catalogue : +77 aliments, +197 plats, 60 plats étiquetés »
```

Le catalogue est complété automatiquement : seuls les nouveaux aliments et plats sont ajoutés, vos modifications,
favoris et plats masqués sont conservés, et les plats existants reçoivent leurs collections. Les futures mises à jour
du catalogue fonctionneront de la même façon (un plat que vous avez supprimé ne revient pas).
Les tables des traitements et du cycle sont créées au démarrage. Sur les téléphones, rouvrir l'appli (2 fois si besoin)
pour charger le nouveau service worker : il gère les boutons « ✅ Pris » des notifications.

**Mise en route** : Santé → 🌸 Cycle → « Activer pour Maman », puis noter les dernières règles (« 📅 Un autre jour »,
plusieurs fois pour avoir des moyennes justes tout de suite). Santé → 💊 Traitements → « ＋ Ajouter ».
Vérifier dans Réglages que chaque compte Google est bien associé à son membre (Papa / Maman) : c'est ce qui envoie
les rappels de traitement et du cycle sur le bon téléphone.

## Mise à jour depuis la v2

```bash
cd ~/famille   # remplacer les fichiers par ceux de la v3 en gardant data/ et .env
docker compose up -d --build
```

Aucune migration manuelle : les nouvelles tables (croissance, repas, courses, placard) et le catalogue de plats
sont créés au démarrage. Le poids déjà saisi est conservé. Sur les téléphones, l'appli se met à jour seule (rouvrir 2 fois si besoin).

## Mise en route

1. Se connecter avec Google sur `https://famille.chezmarci.fr`.
2. **Réglages** : ajuster prénoms, avatars et couleurs ; cliquer **Importer** les vacances scolaires.
3. **Planning** : modifier les routines d'exemple / en ajouter.
4. **Agendas** : « Connecter mon agenda », puis activer les agendas voulus.
5. Sur chaque smartphone : installer l'appli puis **Activer** les notifications.
   - Android/Chrome : menu ⋮ → *Installer l'application*.
   - iPhone (iOS 16.4+) : Safari → *Partager* → *Sur l'écran d'accueil*, puis ouvrir depuis l'icône et activer.
6. Sur la tablette : ouvrir `/display`, saisir le mot de passe, toucher l'horloge pour le plein écran.

### Conseils tablette
- Idéal : **Fully Kiosk Browser** (Android) → URL `https://famille.chezmarci.fr/display`, *Keep screen on*,
  démarrage auto, et éventuellement extinction de l'écran la nuit.
- Sinon Chrome → *Ajouter à l'écran d'accueil* (plein écran) + *Rester activé* dans les options développeur.

## Développement

```bash
npm install
DEV_LOGIN=1 DISPLAY_PASSWORD=test npm run dev
# http://localhost:3000/auth/dev?email=maxime.marci@gmail.com  (connexion sans Google, désactivée en production)
npm test
```

Structure :

```
server/
  index.js            serveur Express, routes des pages
  config.js           variables d'environnement
  db.js               schéma SQLite + données d'exemple
  auth.js             Google OAuth, sessions, mot de passe écran
  api.js              API REST (membres, routines, tâches, messages, vacances, agendas, push, réglages)
  recurrence.js       moteur de récurrence
  agenda.js           calcul du programme jour par jour
  holidays.js         jours fériés + import vacances scolaires
  google-calendar.js  synchronisation Google Agenda
  push.js             Web Push (VAPID) + planificateur des rappels
  health.js           module Santé : API /api/health, temps réel (SSE), rappels, croissance, résumé écran
  meals.js            module Repas : API /api/meals (catalogue, planning, modèles, courses, placard)
  meals-data.js       catalogue (aliments, saisons, plats, collections « Envie de… »)
  cycle-forecast.js   probabilités de la date des prochaines règles
  care.js             traitements au long cours (prises, rappels, stock, ordonnance) et suivi du cycle
  expenses.js         dépenses : API /api/expenses, scan + OCR tesseract, photos des tickets, pointage, export CSV
  budget.js           comptes : API /api/budget, lecture Google Drive (compte de service), bilans enregistrés
  budget-parse.js     lecture des classeurs « Compte joint » et « Suivi Livrets »
  budget-report.js    calcul des bilans personnalisables
  xlsx-lite.js        lecture minimale des fichiers .xlsx
  notify.js           centre de notifications : types, réglages par compte, heures calmes, événements entre parents, historique
  activity.js         suivi pas / sport / alcool / temps dehors : API /api/activity, réception /hook/pas/<jeton>, rappels
scripts/
  migrate-sick.js     import de l'ancienne base sick.db
public/
  admin/              SPA d'administration (JS modules, sans build)
  display/            écran tablette (ES5)
  admin/expense-parse.mjs  lecture d'un ticket (texte OCR) et de la saisie en une ligne — partagé navigateur / serveur
  sw.js               service worker (cache + notifications)
```

API Santé (session parent) : `GET /api/health/state?days=45` · `POST|PUT|DELETE /api/health/medications|temperatures|intakes[/:id]`
· `GET /api/health/events` (SSE) · `GET /api/health/export.csv[?member=ID]|export.json`.

> Le module Santé est un outil de suivi : les intervalles entre prises sont des rappels configurables, pas un avis médical.
> Vérifier la notice ou l'ordonnance.

Sauvegarde : tout est dans `data/famille.db` (SQLite, mode WAL) — sauvegarder le dossier `data/`.

## Idées pour la suite
- Rappel « décongeler pour demain » quand le plat du lendemain vient du congélateur.
- Le repas du soir affiché sur la carte « Préparation du repas » de la tablette.
- **Système d'étoiles** : les coches des enfants donnent des points, récompense en fin de semaine.
- **Mode garde alternée / semaine A-B** pour les activités (déjà possible via « une semaine sur 2 »).
- **Notification « Qui récupère Eline ? »** : attribuer une routine à un parent différent selon le jour.
- Intégration **Home Assistant** / Frigate (ex. « Papa est arrivé 🚗 » sur l'écran).
- Lecture vocale des rappels sur la tablette (Web Speech API) pour les enfants qui ne lisent pas encore.
