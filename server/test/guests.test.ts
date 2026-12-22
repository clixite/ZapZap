import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { openDatabase, type Db } from '../src/db/db';

/** Les comptes invités : combien on en laisse naître. */

let db: Db;

beforeEach(() => {
  db = openDatabase(':memory:');
});
afterEach(() => {
  db.close();
});

describe('POST /api/guest', () => {
  let http: HttpServer;
  let url: string;

  beforeEach(async () => {
    http = createServer(createApp(db));
    await new Promise<void>((resolve) => http.listen(0, resolve));
    url = `http://localhost:${(http.address() as AddressInfo).port}/api/guest`;
  });
  afterEach(() => new Promise<void>((resolve) => http.close(() => resolve())));

  const create = async (from: string, pseudo = 'Nico') =>
    (
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': from },
        body: JSON.stringify({ pseudo, avatar: '⚡' }),
      })
    ).status;

  it('laisse passer une tablée derrière une même adresse, puis arrête', async () => {
    for (let i = 0; i < 30; i++) expect(await create('192.0.2.1')).toBe(200);
    expect(await create('192.0.2.1')).toBe(429);
    expect(await create('192.0.2.2')).toBe(200);
  });

  it('ne se laisse pas contourner en changeant d’adresse dans son propre réseau', async () => {
    for (let i = 0; i < 30; i++) expect(await create(`2001:db8:1:2::${i + 1}`)).toBe(200);
    expect(await create('2001:db8:1:2::99')).toBe(429);
  });

  it('ne compte pas un pseudo refusé', async () => {
    for (let i = 0; i < 40; i++) expect(await create('192.0.2.1', '')).toBe(400);
    expect(await create('192.0.2.1')).toBe(200);
  });
});
