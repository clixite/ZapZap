import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Router } from 'express';
import type { GameState } from '@zapzap/shared';
import { config } from './config';
import { WORDS, homeOf, withHead } from './pageHead';
import { RateLimiter, addressKey } from './rateLimit';
import { isRoomCode, normalizeCode } from './rooms/roomCodes';

/**
 * Ce qu'un lien d'invitation montre avant qu'on n'entre.
 *
 * Deux lecteurs, deux réponses : la messagerie, qui ne lit que l'en-tête HTML
 * de `/j/CODE` pour en faire un aperçu, et l'invité sans compte, à qui
 * l'application dit si la table a encore une chaise avant de l'inscrire.
 *
 * Aucune des deux ne nomme qui que ce soit : le lien se transfère, et ce qu'il
 * affiche est lisible par quiconque le reçoit.
 */

/** Ce que l'invitation a besoin de savoir d'une table. */
export interface InvitePort {
  get(code: string): { state: Pick<GameState, 'phase' | 'players' | 'maxPlayers'> } | undefined;
}

export type InviteStatus = 'open' | 'full' | 'started' | 'unknown';

/**
 * Une demande par invité suffit ; trente d'un coup, c'est tout un café derrière
 * la même box. Au-delà, quelqu'un essaie des codes au hasard.
 */
const newLimiter = () => new RateLimiter(30, 1 / 2);

/** Le client compilé, vu de `src/` comme de `dist/`. */
const CLIENT_DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../../client/dist');

function statusOf(rooms: InvitePort | null, code: string): InviteStatus {
  const room = isRoomCode(code) ? rooms?.get(code) : undefined;
  // Partie finie : la revanche ouvre un autre code, celui-ci ne mène plus à rien.
  if (!room || room.state.phase === 'game-over') return 'unknown';
  if (room.state.phase !== 'lobby') return 'started';
  return room.state.players.length < room.state.maxPlayers ? 'open' : 'full';
}

export function inviteRoutes(
  getRooms: () => InvitePort | null,
  { dist = CLIENT_DIST, publicUrl = config.publicUrl } = {},
): Router {
  const router = express.Router();
  const site = publicUrl.replace(/\/+$/, '');
  const asks = newLimiter();
  const previews = newLimiter();

  /**
   * L'état d'une table, avant l'inscription.
   *
   * Découvrir qu'elle n'existe plus juste après avoir choisi un nom et un
   * avatar, c'est la pire première impression possible.
   */
  router.get('/api/invite/:code', (req, res) => {
    if (!asks.allow(addressKey(req.ip))) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    res.json({ status: statusOf(getRooms(), normalizeCode(req.params.code)) });
  });

  /*
   * L'aperçu, dans la langue de celui qui invite.
   *
   * Le robot de la messagerie ne dit rien de celle du destinataire. Le lien
   * porte donc `?l=`, ajouté par le bouton d'invitation ; le français va de soi.
   */
  router.get('/j/:code', (req, res, next) => {
    const code = normalizeCode(req.params.code);
    const lang = typeof req.query.l === 'string' && Object.hasOwn(WORDS, req.query.l) ? req.query.l : 'fr';
    const { join: invitation, title, description } = WORDS[lang];
    // Trop de demandes : la page s'ouvre quand même, elle cesse seulement de
    // dire quels codes existent.
    const open = previews.allow(addressKey(req.ip)) && statusOf(getRooms(), code) === 'open';
    // Relue à chaque fois : gardée d'avant une mise en ligne, elle nommerait des
    // fichiers qui n'existent plus.
    readFile(join(dist, 'index.html'), 'utf8')
      .then((html) => {
        const page = open
          ? { title: invitation(code), path: `/j/${code}${lang === 'fr' ? '' : `?l=${lang}`}` }
          : { title, path: homeOf(lang) };
        res
          .set({ 'Cache-Control': 'no-cache', 'X-Robots-Tag': 'noindex' })
          .type('html')
          .send(withHead(html, site, { lang, description, ...page }));
      })
      // Un aperçu manqué ne ferme pas la porte : la page ordinaire suit.
      .catch(() => next());
  });

  return router;
}
