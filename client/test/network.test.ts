import { createServer, type Server as HttpServer } from 'node:http';
import { connect, createServer as createRelay, type AddressInfo, type Server as Relay, type Socket as Pipe } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { Server } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameView } from '@zapzap/shared';
import { fakeBrowser } from './browser';

/**
 * Un coup annoncé comme perdu ne se joue jamais plus tard.
 *
 * Le vrai socket.io des deux côtés, et entre eux un réseau qu'on peut couper ou
 * rendre muet : tout se joue dans ce que la bibliothèque garde en file, et une
 * doublure aurait justement caché le défaut.
 */

let url = '';
vi.mock('socket.io-client', async (original) => {
  const real = await original<typeof import('socket.io-client')>();
  return { ...real, io: (options: object) => real.io(url, { ...options, forceNew: true, reconnectionDelay: 50 }) };
});

let http: HttpServer;
let io: Server;
let relay: Relay;
let pipes: Pipe[] = [];
/** Ce que le serveur a reçu, dans l'ordre. */
let received: string[] = [];
let round = { turnsPlayed: 4, currentSeat: 0, turnStep: 'discard' };
/** Le serveur traite les coups mais ses réponses se perdent. */
let losesReplies = false;
let refuses = false;

const network = {
  cut() {
    refuses = true;
    for (const pipe of pipes) pipe.destroy();
    pipes = [];
  },
  restore: () => void (refuses = false),
  /** Rien ne passe plus, et personne n'en est averti. */
  freeze: () => pipes.forEach((pipe) => pipe.pause()),
};

const view = () => ({ code: 'ABCD', you: 'moi', phase: 'playing', roundIndex: 0, players: [], round }) as unknown as GameView;
const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;

beforeEach(async () => {
  vi.resetModules();
  fakeBrowser();
  received = [];
  round = { turnsPlayed: 4, currentSeat: 0, turnStep: 'discard' };
  losesReplies = refuses = false;

  http = createServer();
  io = new Server(http);
  io.on('connection', (socket) => {
    socket.onAny((event: string, ...args: unknown[]) => {
      received.push(event);
      const ack = args.at(-1) as (reply: unknown) => void;
      if (event === 'room:join') {
        socket.emit('game:view', view());
        return ack({ ok: true, code: 'ABCD' });
      }
      if (event === 'game:discard') round = { ...round, turnStep: 'draw' };
      if (losesReplies) return;
      ack({ ok: true });
      socket.emit('game:view', view());
    });
  });
  await new Promise<void>((done) => http.listen(0, done));

  relay = createRelay((client) => {
    if (refuses) return client.destroy();
    const server = connect(portOf(http));
    pipes.push(client, server);
    client.on('error', () => server.destroy()).on('close', () => server.destroy());
    server.on('error', () => client.destroy()).on('close', () => client.destroy());
    client.pipe(server);
    server.pipe(client);
  });
  await new Promise<void>((done) => relay.listen(0, done));
  url = `http://localhost:${portOf(relay)}`;
});

afterEach(async () => {
  const { closeSocket } = await import('../src/socket');
  closeSocket();
  network.cut();
  relay.close();
  await io.close();
  vi.unstubAllGlobals();
});

/** À table, connecté, à soi de jouer. */
async function atTable() {
  const { connectSocket, getSocket } = await import('../src/socket');
  const { useGame } = await import('../src/store/game');
  connectSocket('jeton');
  useGame.getState().listen();
  await vi.waitFor(() => expect(getSocket()!.connected).toBe(true));
  await useGame.getState().join('ABCD');
  expect(useGame.getState().serverView?.round?.turnStep).toBe('discard');
  received = [];
  const discard = () =>
    useGame.getState().play('game:discard', { cardIds: ['S5'] }, { kind: 'discard', cardIds: ['S5'] });
  return { game: useGame, socket: getSocket()!, discard };
}

const offline = { ok: false, error: expect.objectContaining({ code: 'OFFLINE' }) };

describe('un geste fait hors connexion', () => {
  it('échoue tout de suite, et ne part pas au retour du réseau', async () => {
    const { game, socket, discard } = await atTable();
    network.cut();
    await vi.waitFor(() => expect(socket.connected).toBe(false));

    const asked = Date.now();
    expect(await discard()).toBe(false);
    expect(await game.getState().send('room:forfeit')).toBe(false);
    expect(Date.now() - asked).toBeLessThan(200);
    expect(game.getState()).toMatchObject({ pending: null, busy: false, error: expect.any(String) });

    network.restore();
    await vi.waitFor(() => expect(received).toContain('room:join'), 5_000);
    await pause(200);
    expect(received).toEqual(['room:join']);
    expect(game.getState().serverView?.round?.turnStep).toBe('discard');
  });

  it('retire de la file ce qui y est tombé au moment même de la coupure', async () => {
    // Un téléphone qui se réveille : le délai du dernier battement est dépassé,
    // socket.io s'en aperçoit en émettant, met le coup en file, puis coupe.
    const { game, socket, discard } = await atTable();
    (socket.io.engine as unknown as { _pingTimeoutTime: number })._pingTimeoutTime = Date.now() - 1;
    expect(socket.connected).toBe(true);
    const asked = Date.now();
    expect(await discard()).toBe(false);
    expect(Date.now() - asked).toBeLessThan(1_000);

    await vi.waitFor(() => expect(received).toContain('room:join'), 5_000);
    await pause(200);
    expect(received).toEqual(['room:join']);
    expect(game.getState().serverView?.round?.turnStep).toBe('discard');
  });
});

describe('l’ouverture de l’application', () => {
  it('ne présente le jeton qu’une fois, même si l’API le confirme entre-temps', async () => {
    const { connectSocket } = await import('../src/socket');
    const socket = connectSocket('jeton');
    const hellos = vi.fn();
    const drops = vi.fn();
    socket.on('connect', hellos).on('disconnect', drops);
    // L'instant où le transport est ouvert et le serveur n'a pas encore répondu.
    await new Promise<void>((done) => socket.io.once('open', () => done()));
    expect(socket.connected).toBe(false);
    connectSocket('jeton');
    await vi.waitFor(() => expect(hellos).toHaveBeenCalled());
    await pause(300);
    expect(hellos).toHaveBeenCalledTimes(1);
    expect(drops).not.toHaveBeenCalled();
  });
});

describe('un geste fait pendant que l’application s’ouvre', () => {
  it('attend que la connexion aboutisse', async () => {
    const { connectSocket, request } = await import('../src/socket');
    connectSocket('jeton');
    expect(await request('room:create')).toEqual({ ok: true });
  });

  it('échoue avec elle, sans rien laisser en file', async () => {
    const { connectSocket, getSocket, request } = await import('../src/socket');
    network.cut();
    connectSocket('jeton');
    expect(await request('room:create')).toEqual(offline);
    network.restore();
    await vi.waitFor(() => expect(getSocket()!.connected).toBe(true), 5_000);
    await pause(200);
    expect(received).toEqual([]);
  });
});

describe('un coup resté sans réponse', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  });
  afterEach(() => vi.useRealTimers());

  /** Huit secondes de silence, sans les attendre : les paquets, eux, voyagent pour de vrai. */
  const silence = async (seconds: number) => {
    await pause(100);
    await vi.advanceTimersByTimeAsync(seconds * 1_000);
  };

  it('s’il est passé, l’écran suit la partie au lieu d’annoncer un échec', async () => {
    const { game, discard } = await atTable();
    losesReplies = true;
    const move = discard();
    await silence(8);
    expect(await move).toBe(true);
    expect(received).toEqual(['game:discard', 'room:join']);
    expect(game.getState()).toMatchObject({ pending: null, busy: false, error: null });
    expect(game.getState().serverView?.round?.turnStep).toBe('draw');
  });

  it('s’il ne s’est rien passé, le dit, et ne rejoue rien', async () => {
    const { game } = await atTable();
    losesReplies = true;
    const move = game.getState().play('game:zap', undefined, { kind: 'zap' });
    await silence(8);
    expect(await move).toBe(false);
    expect(received).toEqual(['game:zap', 'room:join']);
    expect(game.getState()).toMatchObject({ pending: null, busy: false, error: expect.any(String) });
  });

  it('si plus rien ne répond, rouvre la connexion et retrouve la table', async () => {
    const { game, socket, discard } = await atTable();
    const first = socket.id;
    network.freeze();
    const move = discard();
    await silence(8);
    await silence(4);
    expect(await move).toBe(false);
    await vi.waitFor(() => expect(received).toContain('room:join'), 4_000);
    expect(socket.id).not.toBe(first);
    expect(received).not.toContain('game:discard');
    await vi.waitFor(() => expect(game.getState().error).toBeNull(), 2_000);
  });
});
