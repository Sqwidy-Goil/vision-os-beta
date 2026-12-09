# VISI0N OS — guide de mise en ligne (GitHub Pages + signet iPhone)

## 1. Ce qui est dans le dossier
- `dist/` — build de production **déjà compilée** pour l'adresse `https://sqwidy-goil.github.io/vision-os-beta/`
  (base `/vision-os-beta/`). C'est ce dossier que GitHub Pages doit servir.
- `src/`, `index.html`, `vite.config.ts`, `package.json` — le code source (pour reconstruire).
- `.github/workflows/` — le workflow Pages qui recompile et publie automatiquement à chaque `git push`.
- `HANDOFF.md` — dossier de passation technique complet (invariants, commandes, vérifications).

## 2. Mettre en ligne (deux méthodes)

### A. Automatique (recommandée) — le workflow GitHub Actions
1. Envoyer le code sur la branche `main` du dépôt `Sqwidy-Goil/vision-os-beta`.
2. GitHub → onglet **Actions** : le workflow « Deploy VISI0N OS to GitHub Pages » compile (`npm run verify`)
   et publie `dist/`.
3. GitHub → **Settings → Pages** : source = **GitHub Actions**.
4. Attendre la coche verte, puis ouvrir `https://sqwidy-goil.github.io/vision-os-beta/`.

### B. Manuelle — envoyer `dist/` sur la branche `gh-pages`
```sh
git checkout --orphan gh-pages
git --work-tree=dist add --all
git --work-tree=dist commit -m "VISI0N OS build"
git push origin gh-pages --force
```
Puis **Settings → Pages → source : branche `gh-pages`, dossier `/`**.

> Le service worker est en cache **v20** : à chaque publication, ce numéro doit augmenter
> (`public/service-worker.js`) sinon les iPhones gardent l'ancienne version.
>
> Depuis v19 (et v20), le shell hors ligne s'installe **fichier par fichier** : un morceau manquant
> (musique, image de panorama) ne fait plus échouer l'installation entière, ce qui laissait
> auparavant l'iPhone sans aucune version hors ligne.
>
> Le build écrit aussi `dist/version.json` et une balise `<meta name="vision-build">`. L'app
> compare les deux au retour au premier plan et affiche un bouton **« Reload to update »** :
> une installation sur l'écran d'accueil ne reste plus bloquée sur un ancien build sans que
> vous puissiez le voir. Le rechargement n'est jamais imposé, pour ne pas interrompre ce qui
> est ouvert.

## 2 bis. Vérifier qu'un déploiement est bien arrivé sur l'iPhone
1. Ouvrir `https://sqwidy-goil.github.io/vision-os-beta/version.json` sur l'ordinateur :
   le champ `version` doit correspondre à l'heure du déploiement.
2. Sur l'iPhone, relancer l'app depuis l'icône : si le bouton **Reload to update** apparaît,
   toucher dessus. Sinon, l'app est déjà à jour.
3. En cas de doute, fermer complètement l'app (double-clic sur l'icône d'accueil, glisser vers
   le haut) puis la relancer : le service worker prend la main immédiatement.

## 3. Signet sur iPhone 16e (Safari)
1. Ouvrir `https://sqwidy-goil.github.io/vision-os-beta/` dans **Safari** (pas Chrome).
2. Bouton **Partager** → **Sur l'écran d'accueil** → nom « VISI0N OS ».
3. Lancer depuis l'icône : l'app s'ouvre en plein écran (PWA, `apple-mobile-web-app-capable`).
4. Tourner le téléphone en **paysage**, puis :
   - **Enter VR** pour la vue stéréo Cardboard,
   - autoriser **caméra arrière** (passthrough) et **mouvement** quand Safari le demande,
   - glisser le téléphone dans le Cardboard, régler l'écart des yeux dans Réglages → CARDBOARD VR → *Viewer profile*.

## 4. Réglages à connaître dans l'app (Réglages → CARDBOARD VR)
| Réglage | À quoi ça sert |
|---|---|
| **Viewer profile** | Cardboard v1/v2, viewer large, Quest-like : règle FOV, écart des yeux et distorsion d'un coup. |
| **Guardian boundary / cone** | Avertit quand vous tournez trop loin dans le cône de sécurité. |
| **Comfort turning / snap step** | Rotation par crans (15–90°) au lieu d'un glissement continu. |
| **Comfort vignette** | Assombrit la périphérie pendant les mouvements rapides (mal des transports). |
| **Horizon lock** | Garde l'horizon droit même si le téléphone est incliné. |
| **Motion gain** | Adoucit (0.3×) ou amplifie le suivi de tête. |
| **Stereo comfort** | Réduit l'écart des yeux pour ceux qui louchent. |
| **Spatial audio** | Le son des fenêtres est placé à gauche/droite selon leur position. |
| **Multitasking layout** | Focus / côte à côte / grille 2×2 / surround + « Apply this layout ». |
| **Home space** | Loft, Venice, Aurora, Studio, Passthrough (caméra). |

## 5. Limites honnêtes
- Le navigateur ne donne que l'**orientation** (3DoF) : pas de position 6DoF, pas d'ARKit/LiDAR.
- Caméra arrière et mains (MediaPipe) ne peuvent être validées que sur **un iPhone réel en paysage** :
  le navigateur de bureau ne fournit pas ces capteurs.
- Pas d'application App Store : c'est une PWA, elle passe par Safari et le signet.
