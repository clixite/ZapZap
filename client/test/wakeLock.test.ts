import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWakeLock } from '../src/hooks/useWakeLock';
import { mount } from './miniReact';

vi.mock('react', () => import('./miniReact'));

/** Un verrou d'écran pris doit être rendu, même s'il arrive après notre départ. */

let grants: ((lock: unknown) => void)[] = [];
const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
const makeLock = () => {
  const lock = { released: false, release: vi.fn(async () => void (lock.released = true)) };
  return lock;
};
const grant = async (lock: unknown) => {
  grants.shift()!(lock);
  await Promise.resolve();
  await Promise.resolve();
};
const Table = ({ active }: { active: boolean }) => (useWakeLock(active), null);

beforeEach(() => {
  grants = [];
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', { wakeLock: { request: () => new Promise((done) => grants.push(done)) } });
});
afterEach(() => void vi.unstubAllGlobals());

describe('l’écran gardé allumé', () => {
  it('s’éteint quand on quitte la table', async () => {
    const table = mount(Table, { active: true });
    const lock = makeLock();
    await grant(lock);
    expect(lock.released).toBe(false);
    table.unmount();
    expect(lock.released).toBe(true);
  });

  it('s’éteint aussi si l’accord arrive après le départ', async () => {
    const table = mount(Table, { active: true });
    table.unmount();
    const late = makeLock();
    await grant(late);
    expect(late.released).toBe(true);
  });

  it('ne garde jamais deux verrous', async () => {
    const table = mount(Table, { active: true });
    doc.dispatchEvent(new Event('visibilitychange'));
    const locks = [makeLock(), makeLock()];
    await grant(locks[0]);
    await grant(locks[1]);
    table.unmount();
    expect(locks.every((lock) => lock.released)).toBe(true);
  });
});
