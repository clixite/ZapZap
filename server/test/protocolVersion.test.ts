import { afterEach, beforeEach, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { PROTOCOL_VERSION, type Ack } from '@zapzap/shared';
import { signToken } from '../src/auth/tokens';
import { FAST, startBench, type Bench } from './helpers/bench';

/**
 * Une application installée peut dater d'une version précédente.
 *
 * On l'invite à se mettre à jour, et c'est tout : elle entre, elle joue. La
 * refuser la mettrait dehors en pleine partie, à la seconde de la mise en ligne.
 */
let bench: Bench;
const sockets: Socket[] = [];
beforeEach(async () => {
  bench = await startBench(FAST);
});
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.disconnect();
  return bench.stop();
});

async function arrive(v?: unknown) {
  const { socket: seated } = await bench.player('alice');
  const invited: unknown[] = [];
  const url = (seated.io as unknown as { uri: string }).uri;
  const socket = connect(url, { auth: { token: signToken('u_alice'), v }, transports: ['websocket'], forceNew: true });
  sockets.push(socket);
  socket.on('app:outdated', (payload) => invited.push(payload));
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', () => resolve());
    socket.once('connect_error', reject);
  });
  /** Un accusé revient après ce que le serveur avait déjà envoyé. */
  const ask = (event: string) => new Promise<Ack<{ code: string }>>((resolve) => socket.emit(event, resolve));
  return { invited, ask, socket };
}

it.each([
  ['qui ne dit pas sa version, comme celles d’aujourd’hui', undefined],
  ['d’une version antérieure', PROTOCOL_VERSION - 1],
  ['qui dit n’importe quoi', '99'],
])('une application %s entre, joue, et n’est invitée qu’une fois', async (_which, v) => {
  const { invited, ask, socket } = await arrive(v);
  expect(await ask('room:create')).toMatchObject({ ok: true });
  expect(await ask('room:addBot')).toMatchObject({ ok: true });
  expect(await ask('game:start')).toMatchObject({ ok: true });
  expect(invited).toEqual([{ version: PROTOCOL_VERSION }]);
  expect(socket.connected).toBe(true);
});

it.each([
  ['de la même version', PROTOCOL_VERSION],
  // Le serveur est revenu en arrière : il n'a rien de plus récent à proposer.
  ['plus récente que le serveur', PROTOCOL_VERSION + 1],
])('une application %s n’entend rien', async (_which, v) => {
  const { invited, ask } = await arrive(v);
  expect(await ask('room:create')).toMatchObject({ ok: true });
  expect(invited).toEqual([]);
});
