# ZapZap ⚡

**Le jeu de défausse entre amis, chacun sur son téléphone.**
Créez une partie, partagez un code à 4 lettres, et jouez — sans installation,
sans inscription.

🎮 **[zapzap.clixite-prod.cloud](https://zapzap.clixite-prod.cloud)**

Application web progressive (installable sur iOS et Android) adossée à un
serveur Node.js/Socket.IO qui arbitre la partie : la logique de jeu vit
entièrement côté serveur, aucun joueur ne voit la main d'un autre.

## Le jeu

Le but n'est pas de faire des levées, mais d'avoir la main la plus faible
possible pour annoncer « ZapZap » avant les autres. Dès qu'un joueur dépasse
100 points, la partie s'arrête pour tout le monde, et le plus bas score
l'emporte.

- **Une donne qui se décide** — à chaque manche, le donneur choisit entre 3 et 7
  cartes, le même nombre pour toute la table. Court, c'est une course à qui
  descend le premier ; long, c'est de quoi construire et lâcher gros. La donne
  tourne, chacun exerce ce pouvoir à son tour.
- **Deux actions par tour** — on défausse une carte, un ensemble ou une suite,
  puis on repioche exactement une carte : au talon, ou dans la défausse du tour
  précédent — tête ou queue d'une suite, ou la carte qu'on veut si l'hôte l'a
  choisi.
- **L'annonce** — main à 5 points ou moins, en début de tour. Personne en
  dessous, vous marquez 0 et les autres comptent leur main. Quelqu'un vous égale
  ou vous bat, vous prenez 30. **L'égalité profite au contre-attaquant** : à 5
  pile, c'est un pari.
- **Le rebond** — tomber pile sur 50 ramène à 25, pile sur 100 ramène à 50 et la
  partie continue. De quoi relancer celles qui s'enlisent.

De 2 à 6 joueurs, 20 à 40 minutes.

## Structure

| Dossier | Rôle |
| --- | --- |
| `shared/` | Types et logique de jeu pure (cartes, combinaisons, règles, moteur, robots) |
| `server/` | Express + Socket.IO, authentification JWT, salons, SQLite |
| `client/` | React + Vite + Tailwind, PWA |
| `deploy/` | Image, installation, sauvegarde, restauration, retour arrière |
| `scripts/` | Mise en ligne, bancs d'essai, tests de bout en bout (Playwright) |

## Développement

Il faut Node 22. Aucun réglage : le serveur crée sa base dans `server/data/`.

```bash
npm ci
npm test                 # règles, moteur, robots, serveur, restauration
npm run typecheck
npm run dev:server       # serveur sur :3000
npm run dev:client       # dans un second terminal : client sur http://localhost:5173
```

Sans configuration de messagerie, les liens de connexion par e-mail s'écrivent
dans le terminal du serveur. Les autres réglages sont décrits dans `.env.example`.

**Banc d'essai des robots** — des parties entières de robot contre robot, pour
vérifier que les manches se terminent, que les annonces gardent leur part de
risque, et qu'aucun siège ne gagne plus souvent qu'un autre :

```bash
npm run bench:bots
GAMES=200 PLAYERS=6 npm run bench:bots
```

**Banc de charge** — un serveur local, 1 250 tables de quatre joueurs qui jouent
au rythme d'humains. Le second scénario arrête le serveur en pleine partie, le
relance, et mesure en combien de temps chacun retrouve sa table. Les réglages
sont en tête de `scripts/charge.mjs` :

```bash
npm run build -w server
npm run bench:charge
SCENARIO=redemarrage npm run bench:charge
```

**Parcours de bout en bout** — la suite Playwright est écrite comme une liste
d'histoires utilisateur : inscription, accueil, salon, invitation par code et par
lien, exclusion, deux tables ouvertes en même temps, un tour complet, reconnexion,
règles, profil, manifeste. Chaque histoire est autonome — une qui casse n'emporte
pas les suivantes, on obtient le bilan complet en une exécution.

```bash
npx playwright install chromium                          # une fois
npm run build -w client
PORT=3111 DB_PATH=:memory: JWT_SECRET=dev npx tsx server/src/index.ts &
BASE_URL=http://localhost:3111 npm run e2e
BASE_URL=http://localhost:3111 FULL_GAME=1 npm run e2e   # + la partie jusqu'à la fin
ONLY="salon" BASE_URL=http://localhost:3111 npm run e2e  # une seule histoire
```

## Production

```bash
npm run build            # client (Vite) puis serveur (esbuild → server/dist)
JWT_SECRET=… npm start   # sert l'API, les WebSockets et le client compilé
```

- [deploy/DEPLOY.md](deploy/DEPLOY.md) — déployer, régler, sauvegarder, surveiller ;
- [deploy/INCIDENT.md](deploy/INCIDENT.md) — quand ça casse : une page, dans l'ordre.

---

© 2026 **Clixite SRL** — Avenue Reine Astrid 53, 1300 Wavre, Belgique — BE 0871.430.776.
Tous droits réservés.
