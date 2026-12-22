import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ErrorCode } from '@zapzap/shared';
import { FakeSocket, fakeBrowser } from './browser';

/**
 * Une erreur se lit dans la langue du joueur.
 *
 * Le serveur envoie un code et, pour les anciens clients, une phrase en
 * français. Tout le jeu était traduit en treize langues, sauf l'instant où
 * quelque chose échoue : c'est la phrase qu'on affichait.
 */

const sockets: FakeSocket[] = [];
vi.mock('socket.io-client', () => ({
  io: (options: { auth: { token: string } }) => {
    const socket = new FakeSocket(options);
    sockets.push(socket);
    return socket;
  },
}));

const FRENCH = 'La table est complète.';

async function dutchApp() {
  const i18n = await import('../src/i18n');
  await i18n.setLocale('nl');
  const { connectSocket } = await import('../src/socket');
  connectSocket('jeton');
  sockets[0].accept();
  const { useGame } = await import('../src/store/game');
  return { game: useGame, nl: i18n.t() };
}

beforeEach(() => {
  vi.resetModules();
  sockets.length = 0;
  fakeBrowser();
});
afterEach(() => vi.unstubAllGlobals());

describe('le refus d’une demande', () => {
  const refusal = { ok: false, error: { code: 'ROOM_FULL', message: FRENCH } };

  it('s’affiche dans la langue du joueur, pas dans celle du serveur', async () => {
    const { game, nl } = await dutchApp();
    const sending = game.getState().send('room:join', { code: 'ABCD' });
    sockets[0].sent[0].ack(null, refusal);
    expect(await sending).toBe(false);
    expect(game.getState().error).toBe(nl.errors.ROOM_FULL);

    const playing = game.getState().play('game:discard', { cardIds: ['S5'] }, null);
    sockets[0].sent[1].ack(null, { ok: false, error: { code: 'ILLEGAL_COMBO', message: FRENCH } });
    expect(await playing).toBe(false);
    expect(game.getState().error).toBe(nl.errors.ILLEGAL_COMBO);
  });

  it('perd la phrase du serveur en passant le socket : aucun écran ne peut la montrer', async () => {
    await dutchApp();
    const { request } = await import('../src/socket');
    const reply = request('room:create');
    sockets[0].sent[0].ack(null, refusal);
    expect(await reply).toEqual({ ok: false, error: { code: 'ROOM_FULL' } });
  });

  it('distingue le serveur muet de l’absence de réseau', async () => {
    const { game, nl } = await dutchApp();
    const muted = game.getState().send('game:zap');
    sockets[0].sent[0].ack(new Error('operation has timed out'));
    await muted;
    expect(game.getState().error).toBe(nl.errors.TIMEOUT);

    sockets[0].connected = false;
    await game.getState().send('game:zap');
    expect(game.getState().error).toBe(nl.errors.OFFLINE);
  });

  it('garde un repli lisible pour un code que ce client ne connaît pas encore', async () => {
    const { game, nl } = await dutchApp();
    const { errorText } = await import('../src/i18n/errors');
    const sending = game.getState().send('room:create');
    sockets[0].sent[0].ack(null, { ok: false, error: { code: 'CODE_DE_DEMAIN', message: FRENCH } });
    await sending;
    expect(game.getState().error).toBe(nl.session.unknownError);
    // Un code qui porte le nom d'une méthode d'objet n'est pas une traduction.
    expect(errorText('toString' as ErrorCode)).toBe(nl.session.unknownError);
  });
});

/** Un joueur écarté des tables ouvertes à tous lit jusqu'à quand, et ce qui lui reste. */
describe('les tables ouvertes à tous, fermées pour un temps', () => {
  const until = new Date(2026, 11, 29, 20, 10, 30).getTime();
  const refusal = { ok: false, error: { code: 'OPEN_TABLES_PAUSED', message: FRENCH, until } };
  beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 11, 22), toFake: ['Date'] }));
  afterEach(() => void vi.useRealTimers());

  it('la date traverse le socket, et se lit à la minute où tout se rouvre vraiment', async () => {
    const { game } = await dutchApp();
    const sending = game.getState().send('room:setVisibility', { visibility: 'public' });
    sockets[0].sent[0].ack(null, refusal);
    await sending;
    expect(game.getState().error).toMatch(/29 december.*20:11.*tafel met code/);
  });

  it('retiré d’un salon ouvert, il lit la même phrase', async () => {
    const { game } = await dutchApp();
    game.getState().listen();
    sockets[0].receive('room:closed', { reason: FRENCH, code: 'PAUSED', until });
    expect(game.getState().error).toMatch(/29 december.*20:11/);
  });

  it('l’année se dit quand ce n’est pas celle-ci : dans un an tombe le même jour', async () => {
    await dutchApp();
    const { errorText } = await import('../src/i18n/errors');
    expect(errorText('OPEN_TABLES_PAUSED', until)).not.toContain('2026');
    expect(errorText('OPEN_TABLES_PAUSED', until + 365 * 86_400_000)).toContain('2027');
  });

  it('un lien vers une table ouverte ramène à l’accueil, qui le dit', async () => {
    const { game } = await dutchApp();
    const joining = game.getState().join('ABCD');
    sockets[0].sent[0].ack(null, refusal);
    expect(await joining).toBe(false);
    expect(game.getState()).toMatchObject({ denied: 'ABCD', wantedCode: null });
    expect(game.getState().error).toMatch(/29 december/);
  });

  it('se dit dans les treize langues, date comprise, sans parler de signalement', async () => {
    const i18n = await import('../src/i18n');
    const { errorText } = await import('../src/i18n/errors');
    const said = new Set<string>();
    for (const code of i18n.LOCALES) {
      await i18n.setLocale(code);
      const text = errorText('OPEN_TABLES_PAUSED', until);
      const day = new Intl.DateTimeFormat(code, { day: 'numeric', month: 'long' }).format(until);
      expect(text, code).toContain(day);
      expect(text, code).toContain('ZapZap');
      const { report } = i18n.t().parcours;
      expect(text.toLowerCase(), code).not.toContain(report.toLowerCase().slice(0, 5));
      said.add(text);
    }
    expect(said.size).toBe(13);
  });
});

describe('la fermeture d’une table', () => {
  it('traduit le code, jamais la phrase', async () => {
    const { game, nl } = await dutchApp();
    game.getState().listen();
    sockets[0].receive('room:closed', { reason: 'Vous avez été retiré de la partie.', code: 'REMOVED' });
    expect(game.getState().error).toBe(nl.session.removed);
    sockets[0].receive('room:closed', { reason: 'La table a fermé.', code: 'CLOSED' });
    expect(game.getState().error).toBe(nl.session.closed);
    sockets[0].receive('room:closed', { reason: 'Exclu.', code: 'EXPELLED' });
    expect(game.getState().error).toBe(nl.errors.EXPELLED);
  });

  it('reste traduite face à un serveur qui n’envoie pas encore de code', async () => {
    const { game, nl } = await dutchApp();
    game.getState().listen();
    sockets[0].receive('room:closed', { reason: 'Vous avez été retiré de la partie.' });
    expect(game.getState().error).toBe(nl.session.removed);
  });
});

/*
 * Le garde-fou.
 *
 * Les tests ci-dessus couvrent les chemins d'aujourd'hui. Celui-ci couvre ceux
 * de demain : dans le client, lire la propriété `message` d'une erreur n'a pas
 * d'autre usage que de l'afficher, et elle n'est jamais dans la bonne langue —
 * en français si elle vient du serveur, dans celle du navigateur sinon.
 */
it('aucun fichier du client ne lit le message d’une erreur', () => {
  const root = fileURLToPath(new URL('../src', import.meta.url));
  const culprits: string[] = [];
  for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file)) continue;
    const code = readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const line of code.split('\n')) {
      if (/\.message\b|\{[^}]*\bmessage\b[^}]*\}\s*[=:)]/.test(line)) culprits.push(`${file} : ${line.trim()}`);
    }
  }
  expect(culprits).toEqual([]);
});
