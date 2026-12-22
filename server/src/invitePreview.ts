import express, { type Router } from 'express';
import type { GameState } from '@zapzap/shared';
import { RateLimiter } from './rateLimit';
import { isRoomCode, normalizeCode } from './rooms/roomCodes';

/** Ce que l'invitation a besoin de savoir d'une table. Aucun nom n'en sort. */
export interface InvitePort {
  get(code: string): { state: Pick<GameState, 'phase' | 'players' | 'maxPlayers'> } | undefined;
}

export type InviteStatus = 'open' | 'full' | 'started' | 'unknown';

/**
 * Une demande par invité suffit ; trente d'un coup, c'est tout un café derrière
 * la même box. Au-delà, quelqu'un essaie des codes au hasard.
 */
const PER_ADDRESS = { burst: 30, perSecond: 1 / 2 };

function statusOf(rooms: InvitePort | null, code: string): InviteStatus {
  const room = isRoomCode(code) ? rooms?.get(code) : undefined;
  // Partie finie : la revanche ouvre un autre code, celui-ci ne mène plus à rien.
  if (!room || room.state.phase === 'game-over') return 'unknown';
  if (room.state.phase !== 'lobby') return 'started';
  return room.state.players.length < room.state.maxPlayers ? 'open' : 'full';
}

/**
 * Ce que l'on peut dire d'une invitation à quelqu'un qui n'a pas encore de compte.
 *
 * `GET /api/invite/:code` répond avant l'inscription : découvrir que la table
 * n'existe plus juste après avoir choisi un nom et un avatar, c'est la pire
 * première impression possible.
 */
export function inviteRoutes(getRooms: () => InvitePort | null): Router {
  const router = express.Router();
  const limiter = new RateLimiter(PER_ADDRESS.burst, PER_ADDRESS.perSecond);

  router.get('/api/invite/:code', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!limiter.allow(req.ip ?? 'unknown')) {
      res.status(429).json({ error: 'RATE_LIMITED' });
      return;
    }
    res.json({ status: statusOf(getRooms(), normalizeCode(req.params.code)) });
  });

  return router;
}
