import { useEffect, useMemo, useState } from 'react';
import type { EmoteId, GameView, TransientEvent } from '@zapzap/shared';
import { useTimers } from '../hooks/useTimers';
import { lengthOf, useLastSeconds } from '../hooks/useTurnClock';
import { t as messages, useT } from '../i18n';

/**
 * Ce que la table raconte pendant qu'on joue.
 *
 * Le serveur diffuse un événement transitoire à chaque geste — pose, pioche,
 * annonce, arrivée, départ. Sans restitution, un joueur ne voit la partie
 * avancer que par différence entre deux états : il sait que quelque chose s'est
 * passé, jamais quoi. Ces composants transforment le flux en trois choses :
 *
 *  - une **ligne d'annonce** éphémère, pour l'œil ; à l'oreille, c'est le
 *    narrateur qui raconte (`narration.ts`), autrement et moins souvent ;
 *  - des **bulles d'émotes** au-dessus des sièges ;
 *  - le **compte à rebours** du tour, qui rend visible ce que le serveur fait
 *    déjà : jouer à la place de celui qui laisse filer son temps.
 */

export const EMOTE_GLYPHS: Record<EmoteId, string> = {
  clap: '👏',
  slap: '🫳',
  kiss: '😘',
  laugh: '😂',
  cry: '😭',
  fire: '🔥',
  think: '🤔',
  wow: '😮',
};

const SUIT_GLYPH: Record<string, string> = { S: '♠', H: '♥', D: '♦', C: '♣', X: '★' };
const RANK_LABEL: Record<number, string> = { 1: 'A', 11: 'V', 12: 'D', 13: 'R' };

function shortCard(card: { suit: string; rank: number }): string {
  return `${RANK_LABEL[card.rank] ?? card.rank}${SUIT_GLYPH[card.suit] ?? ''}`;
}

/** Le texte d'un événement, avec les pseudos de la table. */
export function eventText(event: TransientEvent, view: GameView): string | null {
  const f = messages().feed;
  const name = (id: string) => view.players.find((p) => p.id === id)?.pseudo ?? '…';
  const isMe = (id: string) => id === view.you;

  switch (event.type) {
    case 'player-joined':
      return f.joined(event.pseudo);
    case 'player-left':
      return f.leftTable(event.pseudo);
    case 'player-expelled':
      return f.expelled(event.pseudo);
    case 'dealt':
      return isMe(event.dealerId) ? f.youDeal(event.handSize) : f.deals(name(event.dealerId), event.handSize);
    case 'discarded': {
      if (isMe(event.playerId)) return null; // on vient de le faire soi-même
      return f.plays(name(event.playerId), event.combo.cards.map(shortCard).join(' '));
    }
    case 'drew-stock':
      return isMe(event.playerId) ? null : f.drawsBlind(name(event.playerId));
    case 'drew-discard':
      // Information de jeu capitale : tout le monde doit savoir ce qui a été
      // ramassé, c'est le « il construit quelque chose » du §9.2.
      return isMe(event.playerId)
        ? f.youTake(shortCard(event.card))
        : f.takes(name(event.playerId), shortCard(event.card));
    case 'zap-called':
      return event.success ? f.zapWon(name(event.playerId)) : f.zapLost(name(event.playerId));
    case 'player-eliminated':
      return f.eliminated(name(event.playerId));
    case 'player-disconnected':
      return f.disconnected(name(event.playerId));
    case 'player-reconnected':
      return f.reconnected(name(event.playerId));
    case 'player-away':
      return event.away ? f.away(name(event.playerId)) : f.back(name(event.playerId));
    case 'host-changed':
      return f.newHost(name(event.hostId));
    case 'round-scored':
    case 'rematch':
    case 'emote':
      return null; // rendus autrement (écran de décompte, bulle)
  }
}

/**
 * La ligne d'annonce : un événement à la fois, quelques secondes.
 *
 * Elle vit au-dessus de la ligne d'état et ne pousse rien : les annonces
 * passent, la mise en page ne bronche pas.
 */
export function EventTicker({ view, lastEvent }: { view: GameView; lastEvent: TransientEvent | null }) {
  const [text, setText] = useState<string | null>(null);
  const timers = useTimers();

  useEffect(() => {
    if (!lastEvent) return;
    const line = eventText(lastEvent, view);
    if (!line) return;
    setText(line);
    timers.set('line', 3500, () => setText(null));
    // La vue change à chaque coup : ne réagir qu'à l'événement, sinon la ligne
    // se réafficherait à chaque diffusion d'état.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastEvent]);

  return (
    <div className="pointer-events-none flex h-6 items-center justify-center px-4">
      {text && (
        <span className="zz-fade-up max-w-full truncate rounded-full bg-storm-950/80 px-3 py-0.5 text-xs text-paper-100">
          {text}
        </span>
      )}
    </div>
  );
}

/** Suit les émotes et rend, par joueur, la bulle en cours. */
export function useEmoteBubbles(lastEvent: TransientEvent | null): Record<string, EmoteId> {
  const timers = useTimers();
  const [bubbles, setBubbles] = useState<Record<string, EmoteId>>({});

  useEffect(() => {
    if (lastEvent?.type !== 'emote') return;
    const { playerId, emote } = lastEvent;
    setBubbles((current) => ({ ...current, [playerId]: emote }));
    // Une minuterie par joueur : deux réactions croisées ne s'effacent pas l'une
    // l'autre, et la même envoyée deux fois repart pour un tour.
    timers.set(playerId, 2600, () => {
      setBubbles((current) => {
        const { [playerId]: _gone, ...rest } = current;
        return rest;
      });
    });
  }, [lastEvent, timers]);

  return bubbles;
}

/**
 * Le compte à rebours du tour.
 *
 * Le serveur joue à la place du joueur qui laisse filer son temps — c'était
 * déjà vrai, mais invisible : on se faisait jouer une carte sans avertissement.
 * La barre descend et passe à l'ambre dans les dix dernières secondes.
 *
 * Le chiffre change chaque seconde : annoncé tel quel, chaque nombre coupait le
 * précédent et on n'en entendait aucun. Le narrateur prévient deux fois, et c'est
 * tout.
 */
export function TurnCountdown({ deadline, mine }: { deadline: number; mine: boolean }) {
  const t = useT();
  const seconds = useLastSeconds(deadline);
  // La durée totale n'est pas transmise : on la déduit du premier affichage.
  const length = useMemo(() => lengthOf(deadline), [deadline]);

  return (
    <div className="pointer-events-none flex flex-col items-center gap-0.5">
      <div className="h-1 w-24 overflow-hidden rounded-full bg-storm-700">
        <div
          key={deadline}
          className={`zz-drain h-full ${seconds === null ? 'bg-volt-400' : 'bg-flash-400'}`}
          style={{ '--zz-length': `${length}ms` } as React.CSSProperties}
        />
      </div>
      {mine && seconds !== null && (
        <span className="text-center text-xs leading-tight font-bold text-balance text-flash-300">
          {t.table.secondsLeft(seconds)}
        </span>
      )}
    </div>
  );
}
