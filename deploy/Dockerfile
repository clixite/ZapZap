# syntax=docker/dockerfile:1

# ---- Dépendances -----------------------------------------------------------
FROM node:22-bookworm-slim AS deps
WORKDIR /app

# better-sqlite3 se compile à l'installation quand aucun binaire ne convient :
# sans ces outils, `npm ci` échoue sur une image slim.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

# Les manifestes d'abord : la couche d'installation est réutilisée tant que les
# dépendances ne bougent pas, ce qui change tout sur le temps de déploiement.
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci

# ---- Compilation -----------------------------------------------------------
FROM deps AS build
COPY . .
# Facultatif : sans lui, l'empreinte est lue dans .git (voir deploy/build-id.mjs).
ARG GIT_COMMIT=
RUN node deploy/build-id.mjs > BUILD_ID && BUILD_ID="$(cat BUILD_ID)" npm run build

# ---- Dépendances d'exécution -----------------------------------------------
# Une étape à part : si elle échoue, la construction échoue. Elle enchaînait
# auparavant l'installation et le ménage derrière un `|| true` commun, qui
# laissait sortir une image sans dépendances quand le registre ne répondait pas.
FROM deps AS modules
# Le serveur compilé garde ses dépendances natives en externe ; le client, lui,
# est entièrement embarqué dans les fichiers statiques. Tout est déjà dans le
# cache de l'étape précédente : rien n'est téléchargé une seconde fois.
RUN npm ci --omit=dev -w server --include-workspace-root --prefer-offline

# ---- Exécution -------------------------------------------------------------
# Sans compilateur ni cache npm : seulement ce qui sert à tourner.
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Permet à deploy/rollback.sh de retrouver les images précédentes, même quand
# une construction plus récente leur a pris leur étiquette.
LABEL org.opencontainers.image.title="ZapZap"

COPY --from=modules /app ./
COPY --from=build /app/BUILD_ID ./
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist
COPY deploy/entrypoint.sh deploy/moderation.mjs deploy/smoke-image.mjs deploy/

RUN node deploy/smoke-image.mjs

# La base vit sur un volume : elle doit survivre au remplacement du conteneur.
RUN mkdir -p /data
ENV DB_PATH=/data/zapzap.db
VOLUME ["/data"]

EXPOSE 3000
# « Le processus est-il en vie ? », et rien de plus. L'état de la base se lit sur
# /api/health, que regarde la surveillance : remplacer le conteneur ne répare pas
# un disque plein, mais coupe toutes les parties. Ce contrôle ne pilote pas le
# trafic : Traefik lit un fichier statique et ne connaît pas l'état du conteneur.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["sh", "/app/deploy/entrypoint.sh"]
CMD ["node", "server/dist/index.js"]
