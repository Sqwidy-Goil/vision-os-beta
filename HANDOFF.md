# VISI0N OS BETA — dossier de passation

Version exportée le 2026-12-02. Ce dossier contient la **version finale vérifiée en local** du projet,
prête à être reprise par une autre IA ou un autre développeur. Lire ce document en entier avant de modifier quoi que ce soit.

## 1. Ce qu'est le projet

PWA de « spatial computing » privacy-first pour **iPhone Safari en paysage** + **Google Cardboard** :
passthrough caméra arrière non miroir/non déformé, gyroscope paysage uniquement, fenêtres ancrées dans le monde
(quaternions autoritaires), détection des mains MediaPipe + modèle 3D animé qui suit la taille de la paume,
navigation **mains seules** en VR (pointer + pincer ou dwell), ~22 applications réelles (navigateur, YouTube,
photos locales, notes, calculatrice, horloge, Spotify, jeux, scanner, fichiers, réglages, bibliothèque spatiale…).
Aucune donnée ne quitte l'appareil sauf demandes explicites (Spotify/YouTube/OpenAI côté utilisateur).

## 2. État exact de cette exportation

- **En ligne (publié, vérifié)** : commit `b5ba734` sur `https://github.com/Sqwidy-Goil/vision-os-beta.git`,
  site `https://sqwidy-goil.github.io/vision-os-beta/`. C'est la version **avant** la refonte visuelle Quest.
- **Ce dossier** : état local **après** la refonte visuelle « Quest-like » (chrome graphite opaque, icônes vectorielles
  partagées, taskbar tuiles, bibliothèque spatiale `app-library`, notifications VR sur deux lignes). **Non publié.**
- Vérifications exécutées sur cet état, toutes vertes :
  - `eslint .` — 0 erreur ; `tsc --noEmit` — 0 erreur.
  - `vitest run` — **56 fichiers / 620 tests passés**.
  - `vite build` avec `VITE_BASE_PATH=/vision-os-beta/` — succès (voir `dist/`).
  - Orchestration Chrome headless CDP : `verification/vr-defect-check.mjs` vert
    (tour de tête physique à droite = forward.x ≈ +0.499, fenêtre world-lock immobile, luminosité caméra 128 préservée
    mono et VR, main overlay double-face présente et mise à l'échelle selon la paume, ordre de rendu stéréo complet, 0 erreur runtime).
  - `verification/redesign-visual-check.mjs` vert + captures dans `captures/`
    (accueil mono avec launcher à icônes vectorielles, fenêtre bibliothèque mono, VR deux yeux avec passthrough gris,
    taskbar tuiles, notification lisible sur deux lignes).
- **Non vérifié sur matériel réel** : iPhone Safari physique. Les fixtures CDP (caméra canvas, mains synthétiques,
  orientation simulée) sont des tests d'orchestration ; elles ne prouvent ni l'inférence MediaPipe sur de vraies mains,
  ni l'orientation caméra Safari, ni les performances iPhone, ni le gyroscope réel.
  **L'acceptation finale exige un test physique iPhone Safari en paysage.** Ne jamais affirmer le contraire.

## 3. Organisation du dossier

- `src/` — application web complète (cœur `core/`, spatial `spatial/`, applications `applications/`).
  - `src/spatial/interfaceIcons.ts` : système d'icônes vectorielles partagé (Path2D canvas + SVG DOM).
  - `src/applications/appLibrary.ts` : bibliothèque spatiale (catégories, pagination, ouverture réelle des apps).
  - `src/spatial/spatialNotification.ts` : notifications VR enveloppées sur 2 lignes (plus de compression illisible).
- `tests/` — 56 fichiers Vitest (environnement node, mocks canvas).
- `public/` — assets, `service-worker.js` (**cache v16**), manifest, offline.
- `index.html`, `vite.config.ts`, `vitest.config.ts`, `tsconfig.json`, `eslint.config.js`, `package.json`, `package-lock.json`.
- `.github/` — workflow de déploiement Pages existant.
- `dist/` — build de production prêt à servir (base `/vision-os-beta/`).
- `verification/` — scripts d'orchestration CDP (voir §5).
- `captures/` — preuves visuelles de l'état exporté.
- `docs/`, `scripts/`, `README.md`, `DEVELOPMENT.md` — documentation existante.
- `App/ Config/ Core/ Interface/ Modules/ Resources/ Scanning/ Spatial/ Tracking/ VR/ native/ VISI0NSpatial.xcodeproj` —
  **expérimentation native iOS abandonnée**, conservée pour fidélité au dépôt. Inactive : ne pas la reprendre,
  ne pas la mélanger avec le code web (`src/`). Tout le produit vivant est dans `src/`.

## 4. Commandes (Node ≥ 20.19)

```sh
npm ci
npm run verify          # lint + typecheck + tests + build
npm run dev             # serveur dev ; ouvrir http://localhost:5173/VISI0N-OS-BETA/
npm run build           # build production
npm run preview         # sert dist/
```

Pièges connus :
- Le base path de dev est `/VISI0N-OS-BETA/` ; en production Pages il faut `VITE_BASE_PATH=/vision-os-beta/`
  (sous Windows/git-bash : `MSYS_NO_PATHCONV=1 VITE_BASE_PATH=/vision-os-beta/ npm run build`).
- Vite peut binder en IPv6 : utiliser `http://localhost:5173/...`, pas `127.0.0.1`.
- À chaque publication, **incrémenter `CACHE_NAME` dans `public/service-worker.js`** (actuellement v16),
  sinon les clients gardent l'ancien shell. Le SW évince aussi les service workers étrangers sur origine partagée (Pages).

## 5. Vérification orchestration (Chrome headless + CDP)

Lancer Chrome :
```sh
chrome --headless=new --remote-debugging-port=9222 --user-data-dir=<profil-neuf> \
  --use-fake-ui-for-media-stream --use-fake-device-for-media-stream \
  --autoplay-policy=no-user-gesture-required --no-first-run --window-size=874,430 about:blank
```
Puis, avec le serveur dev lancé :
```sh
VISION_BASE_URL=http://localhost:5173/VISI0N-OS-BETA/ node verification/vr-defect-check.mjs
VISION_BASE_URL=http://localhost:5173/VISI0N-OS-BETA/ node verification/redesign-visual-check.mjs
```
- `vr-defect-check.mjs` : référence gyroscope prouvée iOS (post-multiplication), passthrough, ancrage monde, mains.
- `redesign-visual-check.mjs` : captures mono/VR de l'interface (fixture caméra canvas intégrée).
- `production-vr-smoke.mjs` : smoke du site publié ; si le fetch de readiness échoue derrière proxy, `VISION_SKIP_READY=1`.
- Ces scripts écrivent leurs PNG à côté d'eux-mêmes. Ils exigent `three` résolvable (lancer depuis la racine du projet après `npm ci`).

## 6. Invariants techniques à ne pas casser

- **Motion paysage (prouvé iOS)** : `q = Euler(beta, alpha, -gamma, 'YXZ') × Rx(-90°) × Rz(-angleÉcran)`
  (post-multiplication) ; calibration = inverse du premier quaternion device. Un tour de tête physique à droite
  en paysage doit donner `forward.x > 0`. Voir `src/core/motion.ts` et `tests/motion.test.ts`.
- **Quaternions autoritaires** pour toute pose de fenêtre (`windowState.ts`, schéma v2) ; `rotation` n'est que dérivé.
- **Hit regions exactes** : `WINDOW_CHROME_HEIGHT 92`, `WINDOW_CONTROL_OFFSETS [52,140,228,316,404,492,580,668]`,
  rayon 40 ; taskbar `2048×256`, 9 slots, `NAVIGATION_WIDTH 300`. Les tests verrouillent ces valeurs.
- **Stéréo Cardboard** : même mapping radial inverse pour pixels et rayons de pointage (6 itérations Newton) ;
  fade depuis le noir à l'entrée VR ; décodage sRGB caméra une seule fois ; overlay mains rendu par caméra d'œil.
- Contenu des applications **opaque** (`globalAlpha = 1`) ; la transparence « glass » ne touche que le chrome
  (alpha 0.96 → 0.74). Test dédié dans `tests/windowState.test.ts`.
- Notifications spatiales : jamais `fillText(..., maxWidth)` sur un long message (compression illisible) ;
  enveloppe 2 lignes + ellipsis (`spatialNotification.ts`).

## 7. Contraintes de livraison (impératives)

- Seul dépôt public autorisé : `https://github.com/Sqwidy-Goil/vision-os-beta.git`
  (site `https://sqwidy-goil.github.io/vision-os-beta/`). Le dépôt `test1463` est **interdit**, même si un `origin`
  local pointe ailleurs. Pas de force-push, pas de publication vers un autre dépôt.
- Ne publier que sur demande explicite de l'utilisateur ; vérifier 3 cycles (lint/types/tests/build + orchestration) avant.
- Livrer des fonctionnalités réelles et vérifiées ; être honnête sur les limites matérielles (pas d'ARKit/LiDAR natif,
  pas de signature iOS, gyroscope = orientation seule, pas de position 6DoF).
- Acceptation caméra/mains : **iPhone Safari physique en paysage** obligatoire avant d'annoncer un succès device.

## 7 bis. Mise à jour « Quest pass » (2026-12-02, session actuelle)

- **Nouveaux modules** dans `src/spatial/` : `guardian.ts`, `comfort.ts`, `viewerProfiles.ts`,
  `performanceGovernor.ts`, `layouts.ts`, `spatialAudio.ts`, `environments.ts`, `casting.ts`,
  et le câblage `questRuntime.ts` (une seule classe qui relie ces modules à la scène).
- **Branché dans `scene.ts`** : guardian (avertissements de cône + budget de mouvement), vignette de confort,
  profils de viewer (FOV / IPD / distorsion), comfort turning (snap), horizon lock, motion gain,
  layouts multitâche (`applyLayout`), audio spatial (listener + ping directionnel), environnements « home spaces »,
  dimming des fenêtres non focalisées (`SpatialWindow.setFocusDim`).
- **Réglages** (Réglages → CARDBOARD VR) : viewer profile, guardian, comfort turning, vignette, horizon lock,
  motion gain, stereo comfort, spatial audio, multitâche (layout), home space. Tous persistés (`types.ts`, `settings.ts`).
- **Interface premium** : palette par défaut `aurora`, chrome graphite opaque, bouton VR en pilule claire,
  badges d'état sobres, tuiles d'environnement peintes avec leur propre ciel, étiquette « BETA » retirée
  (titre, manifest, service worker **v17**).
- **Vérifications** : `tsc --noEmit` 0 erreur, `vitest run` **666 tests / 59 fichiers** verts,
  `vite build` OK (base `/vision-os-beta/`), chargement navigateur sans erreur runtime.
- **Publié** : commits `7c07f45` (couche Quest), `7b9d89b` (lint CI), `ee3d123` (head-locked exact +
  panneau Réglages ancré au viewport). Site à jour, workflow Pages vert, cache **v17**.
- **Non fait** : test physique iPhone Safari paysage (seul l'utilisateur peut le faire).
- **Annulé** : tentative de remplacement du modèle de mains 3D (solveur anatomique + modèle procédural,
  2026-12-02) — abandonnée sur demande de l'utilisateur ; le dépôt est resté sur `ee3d123`, le modèle
  `hand-cc0.glb` et la logique d'origine sont inchangés. Ne pas relancer sans demande explicite.

## 8. Reste à faire (honnête)

1. Refonte DOM iPhone partielle : `index.html` (copie, theme-color, launcher « Library ») et icônes SVG sont faits ;
   `src/styles.css` conserve le style glass antérieur — harmonisation visuelle complète des panneaux à finir.
2. Validation physique iPhone Safari paysage de CET état (refonte incluse) : non faite.
3. Publication de la refonte : non faite (en ligne = `b5ba734` pré-refonte). Incrémenter le cache SW au moment venu.
4. ~~Inclinaison résiduelle des surfaces head-locked~~ : **corrigée** (`ee3d123`, yeux et fenêtres utilisent
   le quaternion de vue exact ; test `tests/sceneHeadLock.test.ts`).
## Mise à jour « fiabilité de déploiement » (session actuelle)

Objectif : supprimer les causes de « l'iPhone garde une vieille version / rien ne se passe »,
sans toucher aux invariants (§6).

- **Workflow Pages corrigé** : `deploy.yml` fait `build` **puis** `deploy`
  (`actions/deploy-pages@v4`). Le job `build` seul n'installait l'artefact sans jamais le publier.
- **Service worker v19** : le shell s'installe avec un `cache.add()` par fichier et non plus
  `cache.addAll()` (atomique : un seul 404 annulait toute l'installation, laissant l'appareil
  sans cache hors ligne). La musique passe en `LAZY_ASSETS` (mise en cache opportuniste).
- **Version de build vérifiable** : `vite.config.ts` écrit `dist/version.json` et injecte
  `<meta name="vision-build">` ; `src/core/serviceWorkerRegistration.ts` expose
  `runningBuildVersion()` / `findNewerBuild()`, `src/core/updateNotice.ts` l'état du bouton.
  `main.ts` vérifie au focus, au retour au premier plan et 4 s après le chargement, puis affiche
  `#update-button` (« Reload to update »). Jamais de rechargement automatique.
- **Source maps hors production** : `VITE_SOURCEMAP=1` pour les récupérer ; les `.map`
  (5 Mo) ne sont plus publiés sur Pages.
- **Musique à la demande** : le lecteur ne définit plus `audio.src` au lancement
  (`preload = 'none'`), le premier appui sur Play charge le morceau.
- **Tests** : `tests/buildVersion.test.ts` (7), `tests/updateNotice.test.ts` (4),
  `tests/serviceWorkerInstall.test.ts` (5), `tests/offlineShell.test.ts` (4) ;
  `tests/deliveryPolicy.test.ts` et `tests/music.test.ts` mis à jour (la version de cache est
  lue depuis la source du worker, plus de numéro codé en dur).
- **Vérifications locales** : `tsc --noEmit` 0 erreur, `eslint .` 0 erreur,
  `vitest run` **730 tests / 74 fichiers** verts, `vite build` OK.
- **Non vérifié** : iPhone Safari physique (toujours vrai), et le premier passage du nouveau
  workflow Pages (il ne peut être vérifié qu'après un push).
