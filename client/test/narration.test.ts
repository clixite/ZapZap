import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Card, GameView, TransientEvent } from '@zapzap/shared';
import { createNarrator, type Narrator } from '../src/narration';
import { REVEAL_AT } from '../src/hooks/useStagedView';

/**
 * Suivre une partie sans la voir.
 *
 * Entre deux de mes tours, neuf messages passaient en trois secondes, dont pas
 * un ne disait la carte que je venais de piocher. On joue ici un tour entier au
 * narrateur et on relit ce qu'il a dit, dans l'ordre.
 */

const C = (suit: Card['suit'], rank: number): Card => ({ suit, rank }) as Card;
const single = (...cards: Card[]) => ({ kind: 'single' as const, cards });

type Patch = { phase?: GameView['phase']; you?: object; round?: object; deadline?: number | null };
function table({ phase = 'playing', you = {}, round = {}, deadline = null }: Patch = {}): GameView {
  const player = (id: string, seat: number, pseudo: string, extra: object = {}) => ({
    id, seat, pseudo, totalScore: 0, away: false, isBot: seat > 0, eliminated: false, ...extra,
  });
  return {
    code: 'TEST',
    you: 'me',
    phase,
    roundIndex: 0,
    turnDeadline: deadline,
    players: [
      player('me', 0, 'Camille', { totalScore: 34, ...you }),
      player('volt', 1, 'Volt'),
      player('flash', 2, 'Flash'),
      player('turbo', 3, 'Turbo'),
    ],
    round: {
      roundIndex: 0, dealerSeat: 2, currentSeat: 1, turnStep: 'discard', canZap: false,
      myHand: [C('S', 4), C('H', 12)], drawOptions: null, zapCall: null, roundScores: null,
      ...round,
    },
  } as unknown as GameView;
}

let said: { text: string; urgent: boolean }[];
let narrator: Narrator;
const texts = () => said.map((line) => line.text);
/** Le serveur envoie la vue, puis l'événement : toujours dans cet ordre. */
const step = (view: GameView, event?: TransientEvent) => {
  narrator.see(view);
  if (event) narrator.hear(event);
};

beforeEach(() => {
  vi.useFakeTimers();
  said = [];
  narrator = createNarrator((text, urgent = false) => void said.push({ text, urgent }));
});
afterEach(() => {
  narrator.stop();
  vi.useRealTimers();
});

/** Trois robots rapides : une action toutes les 800 ms, comme sur le serveur. */
function robots() {
  const acts: [GameView, TransientEvent][] = [
    [table({ round: { currentSeat: 1, turnStep: 'draw' } }), { type: 'discarded', playerId: 'volt', combo: single(C('H', 11), C('C', 11)) }],
    [table({ round: { currentSeat: 2 } }), { type: 'drew-stock', playerId: 'volt' }],
    [table({ round: { currentSeat: 2, turnStep: 'draw' } }), { type: 'discarded', playerId: 'flash', combo: single(C('C', 13)) }],
    [table({ round: { currentSeat: 3 } }), { type: 'drew-discard', playerId: 'flash', card: C('S', 1) }],
    [table({ round: { currentSeat: 3, turnStep: 'draw' } }), { type: 'discarded', playerId: 'turbo', combo: single(C('D', 8)) }],
    [table({ round: { currentSeat: 0 } }), { type: 'drew-stock', playerId: 'turbo' }],
  ];
  for (const [view, event] of acts) {
    vi.advanceTimersByTime(800);
    step(view, event);
  }
}

describe('entre deux de mes tours', () => {
  it('dit les coups de trois robots en une seule phrase, après « à vous »', () => {
    step(table());
    robots();
    vi.advanceTimersByTime(5_000);
    expect(texts()).toEqual([
      'À vous de défausser. Volt pose Valet de cœur, Valet de trèfle. Flash pose Roi de trèfle et prend As de pique. Turbo pose 8 de carreau.',
    ]);
  });

  it('ne dit jamais ce qu’un adversaire tire du talon : seulement ses cartes publiques', () => {
    step(table());
    robots();
    vi.advanceTimersByTime(5_000);
    expect(texts().join(' ')).not.toMatch(/pioche/);
    expect(texts().join(' ')).not.toMatch(/[♠♥♦♣]/);
  });

  it('n’attend pas mon tour quand un humain réfléchit : un temps de silence suffit', () => {
    step(table());
    vi.advanceTimersByTime(5_000);
    step(table({ round: { turnStep: 'draw' } }), { type: 'discarded', playerId: 'volt', combo: single(C('D', 8)) });
    vi.advanceTimersByTime(5_000);
    step(table({ round: { currentSeat: 2 } }), { type: 'drew-stock', playerId: 'volt' });
    vi.advanceTimersByTime(5_000);
    expect(texts()).toEqual(['Au tour de Volt.', 'Volt pose 8 de carreau.', 'Au tour de Flash.']);
  });

  it('ne raconte pas une coupure réseau d’une seconde', () => {
    step(table());
    vi.advanceTimersByTime(5_000);
    narrator.hear({ type: 'player-disconnected', playerId: 'volt', graceSeconds: 60 });
    vi.advanceTimersByTime(600);
    narrator.hear({ type: 'player-reconnected', playerId: 'volt' });
    vi.advanceTimersByTime(5_000);
    expect(texts()).toEqual(['Au tour de Volt.']);
  });

  it('se tait sur les réactions', () => {
    step(table());
    vi.advanceTimersByTime(5_000);
    narrator.hear({ type: 'emote', playerId: 'volt', emote: 'clap' });
    vi.advanceTimersByTime(5_000);
    expect(texts()).toEqual(['Au tour de Volt.']);
  });
});

describe('mon tour', () => {
  const mine = (round: object = {}) => table({ round: { currentSeat: 0, ...round } });

  it('dit l’étape de pioche et ce qu’on peut prendre', () => {
    step(mine());
    vi.advanceTimersByTime(1_000);
    const options = [{ cardId: 'C13', card: C('C', 13) }];
    narrator.played(['S4']);
    step(mine({ turnStep: 'draw', myHand: [C('H', 12)], drawOptions: options }), {
      type: 'discarded', playerId: 'me', combo: single(C('S', 4)),
    });
    vi.advanceTimersByTime(1_000);
    expect(texts()).toEqual(['À vous de défausser.', 'À vous de piocher. À prendre\u00a0: Roi de trèfle.']);
  });

  it('dit la carte que je viens de tirer, et ce que vaut ma main', () => {
    step(mine({ turnStep: 'draw', myHand: [C('H', 12)], drawOptions: [] }));
    vi.advanceTimersByTime(1_000);
    said = [];
    step(table({ round: { myHand: [C('H', 12), C('D', 7)] } }), { type: 'drew-stock', playerId: 'me' });
    expect(texts()).toEqual(['Vous piochez 7 de carreau. Votre main vaut 17 points.']);
  });

  it('prévient quand je peux annoncer', () => {
    step(mine({ canZap: true, myHand: [C('S', 4)] }));
    vi.advanceTimersByTime(1_000);
    expect(texts()).toEqual(['À vous de défausser. Votre main vaut 4 points, vous pouvez annoncer ZapZap.']);
  });

  it('dit ce que le serveur a posé à ma place', () => {
    step(mine());
    vi.advanceTimersByTime(1_000);
    said = [];
    step(table({ round: { myHand: [C('S', 4), C('D', 7)] } }), {
      type: 'discarded', playerId: 'me', combo: single(C('H', 12)),
    });
    narrator.hear({ type: 'drew-stock', playerId: 'me' });
    expect(texts()).toEqual(['Posé à votre place\u00a0: Dame de cœur.', 'Vous piochez 7 de carreau. Votre main vaut 11 points.']);
  });

  it('dit que c’est à moi de donner', () => {
    step(table({ phase: 'dealing', round: { dealerSeat: 0, currentSeat: 1 } }));
    vi.advanceTimersByTime(1_000);
    expect(texts()).toEqual(['À vous de donner.']);
  });

  it('ne m’appelle pas quand un robot joue pour moi', () => {
    step(table({ you: { away: true }, round: { currentSeat: 0 } }));
    vi.advanceTimersByTime(5_000);
    expect(texts()).toEqual([]);
  });
});

describe('le temps qui reste', () => {
  it('se dit deux fois, à vingt puis à dix secondes, et la seconde fois coupe la parole', () => {
    step(table({ deadline: Date.now() + 45_000, round: { currentSeat: 0 } }));
    vi.advanceTimersByTime(44_900);
    expect(said.slice(1)).toEqual([
      { text: 'Plus que 20 secondes pour jouer.', urgent: false },
      { text: 'Plus que 10 secondes pour jouer.', urgent: true },
    ]);
  });

  it('ne se dit pas quand c’est à un autre de jouer', () => {
    step(table({ deadline: Date.now() + 45_000 }));
    vi.advanceTimersByTime(44_900);
    expect(texts()).toEqual(['Au tour de Volt.']);
  });

  it('se tait dès que j’ai joué', () => {
    step(table({ deadline: Date.now() + 45_000, round: { currentSeat: 0 } }));
    vi.advanceTimersByTime(30_000);
    step(table({ deadline: Date.now() + 45_000 }));
    vi.advanceTimersByTime(44_000);
    expect(texts().filter((line) => line.includes('10 secondes'))).toEqual([]);
  });
});

describe('la fin de manche', () => {
  const scored = (success: boolean, points: number, total: number) =>
    table({
      phase: 'round-scoring',
      you: { totalScore: total },
      round: { zapCall: { playerId: 'volt', success, value: 4, beatenBy: [] }, roundScores: { me: points } },
    });

  it('garde le verdict et mes points jusqu’à ce que l’écran les montre', () => {
    step(table());
    vi.advanceTimersByTime(100);
    step(scored(true, 9, 43), { type: 'zap-called', playerId: 'volt', success: true });
    vi.advanceTimersByTime(REVEAL_AT - 10);
    expect(texts()).toEqual(['Volt annonce ZapZap.']);
    vi.advanceTimersByTime(20);
    expect(texts()).toEqual(['Volt annonce ZapZap.', 'Réussi\u00a0! Vous prenez 9 points. Votre total\u00a0: 43 points.']);
  });

  it('dit tout de suite où l’on en est quand on arrive en plein décompte', () => {
    step(scored(false, 0, 34));
    vi.advanceTimersByTime(1_000);
    expect(texts()).toEqual(['Volt annonce ZapZap. Contré\u00a0! Vous ne prenez aucun point. Votre total\u00a0: 34 points.']);
  });

  it('ne traîne pas les coups d’avant l’annonce', () => {
    step(table());
    step(table({ round: { turnStep: 'draw' } }), { type: 'discarded', playerId: 'flash', combo: single(C('D', 8)) });
    step(scored(true, 9, 43), { type: 'zap-called', playerId: 'volt', success: true });
    vi.advanceTimersByTime(3_000);
    expect(texts().join(' ')).not.toMatch(/8 de carreau/);
  });
});
