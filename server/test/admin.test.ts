import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameHistoryEntry } from '@zapzap/shared';
import { runAdminCommand } from '../src/admin';
import { recordGameOver } from '../src/rooms/recordGameOver';
import { jpeg } from './helpers/jpeg';
import { killServers, startServer as startProcess } from './serverProcess';
import { seat, startServer, type TestServer } from './support/server';

/**
 * Ce que fait l'éditeur d'un signalement : le lire, retirer une photo, changer
 * un nom — et que la table ouverte au même moment le voie.
 */

describe('les commandes', () => {
  let server: TestServer;
  const NOW = Date.UTC(2026, 11, 22, 20, 11);
  const run = (...args: string[]) =>
    runAdminCommand(args, {
      users: server.users,
      rooms: server.rooms,
      push: { hasSubscription: () => true },
      publicUrl: 'https://jeu.test',
    });

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
    server = await startServer();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await server.stop();
  });

  const report = (reporterId: string, reason: 'name' | 'photo' | 'behaviour', extra = {}) =>
    server.users.moderation.report(
      { reporterId, reportedId: 'u_bob', pseudo: 'bob', photo: '', code: 'KRTL', reason, ...extra },
      NOW,
    );
  const photoOf = (id: string) => server.users.get(id)!.photo;

  it('liste ce qui attend, par joueur, du plus signalé au moins signalé', async () => {
    await seat(server, 'alice', 'bob', 'carl');
    expect(run('signalements')).toMatch(/^Aucun signalement à traiter\.\n/);
    report('u_alice', 'behaviour', { reportedId: 'u_carl', pseudo: 'carl' });
    report('u_alice', 'name');
    report('u_carl', 'name', { code: 'ABCD' });
    report('u_carl', 'behaviour');
    server.users.updateProfile('u_bob', 'Robert', '🦊');

    const text = run('signalements');
    expect(text).toMatch(/^2 joueurs signalés, 4 signalements à traiter\./);
    expect(text.indexOf('u_bob')).toBeLessThan(text.indexOf('u_carl'));
    expect(text).toMatch(/affiché aujourd’hui : « Robert » 🦊, sans photo/);
    expect(text).toMatch(/nom +« bob » \(changé depuis\) — 2 joueurs, tables KRTL, ABCD, dernier le 2026-12-22 20:11 UTC/);
    expect(text).toMatch(/comportement +« carl » — 1 joueur, table KRTL/);
    expect(text).not.toContain('u_alice');
  });

  it('un nom écrit pour tromper le terminal n’y agit pas', async () => {
    await seat(server, 'alice', 'bob');
    report('u_alice', 'name', { pseudo: 'x\u001b[2J\u202Ey' });
    expect(run('signalements')).toContain('« x\\u{1b}[2J\\u{202e}y »');
  });

  it('retire une photo, chez tous ceux qui portent la même, et la table ouverte le voit', async () => {
    const { players, room } = await seat(server, 'alice', 'bob', 'carl');
    const [same, other] = [jpeg(1), jpeg(2)];
    for (const [id, photo] of [['u_bob', same], ['u_carl', same], ['u_alice', other]] as const) {
      server.users.updatePhoto(id, photo);
      server.rooms.profileChanged(server.users.get(id)!);
    }
    await players[0].nextView((view) => view.players.every((p) => p.photo));
    const address = photoOf('u_bob')!;
    const hash = /([\w]+)\.jpg/.exec(address)![1]!;
    report('u_alice', 'photo', { photo: hash });
    report('u_alice', 'name');
    expect(run('signalements')).toContain(`https://jeu.test${address}`);

    expect(run('photo', 'u_bob')).toMatch(/Photo retirée.*2 comptes/s);
    const seen = await players[0].nextView((view) => !view.players[1]!.photo && !view.players[2]!.photo);
    expect(seen.players[0]!.photo).toBe(photoOf('u_alice'));
    expect(room.state.players[1]!.photo).toBeNull();
    expect((await fetch(`${server.url}${address}`)).status).toBe(404);
    // Seul le signalement de la photo est réglé ; celui du nom attend toujours.
    expect(server.users.moderation.listOpen().map((r) => r.reason)).toEqual(['name']);
    expect(() => run('photo', 'u_bob')).toThrow('n’a pas de photo');
  });

  it('remplace un pseudo : à la table, au classement et dans les parties passées de chacun', async () => {
    const { players, room } = await seat(server, 'alice', 'bob');
    room.state.players.forEach((p, i) => Object.assign(p, { finishRank: i + 1, totalScore: i }));
    recordGameOver(server.users, room);
    report('u_alice', 'name');
    report('u_alice', 'behaviour');

    expect(run('pseudo', 'u_bob', 'Joueur', '12')).toContain('« Joueur 12 »');
    const seen = await players[0].nextView((view) => view.players[1]!.pseudo === 'Joueur 12');
    expect(seen.players[1]!.avatar).toBe('⚡');
    const [game] = server.users.getHistory('u_alice') as [GameHistoryEntry];
    expect(game.standings.map((line) => line.pseudo)).toEqual(['alice', 'Joueur 12']);
    expect(server.users.moderation.listOpen().map((r) => r.reason)).toEqual(['behaviour']);
    expect(run('classer', 'u_bob')).toContain('1 signalement');
    expect(run('signalements')).toMatch(/^Aucun signalement à traiter\.\n/);
  });

  describe('répondre à quelqu’un', () => {
    const finished = (code: string, score: number) =>
      server.users.addHistoryEntry('u_bob', {
        code,
        playedAt: NOW,
        playersCount: 2,
        myScore: score,
        myRank: 2,
        won: false,
        standings: [{ pseudo: 'Adversaire', avatar: '⚡', score: 3 }, { pseudo: 'bob', avatar: '⚡', score }],
      });

    it('montre ce que la base sait de lui, sans rien des autres', async () => {
      const { room } = await seat(server, 'alice', 'bob');
      finished('WXYZ', 34);
      server.users.attachEmail('u_bob', 'bob@exemple.test');
      server.users.moderation.hide('u_bob', 'u_alice');
      server.users.moderation.pause('u_bob', Date.now() + 86_400_000);
      report('u_alice', 'name');

      // Une table neuve met jusqu'à deux secondes à s'écrire.
      const text = await vi.waitFor(() => {
        expect(run('compte', 'bob@exemple.test')).toContain(room.code);
        return run('compte', 'bob@exemple.test');
      }, 4_000);
      expect(text).toContain('u_bob');
      expect(text).toContain('bob@exemple.test');
      expect(text).toMatch(/2026-12-22 20:11 UTC +WXYZ +2e sur 2, 34 points/);
      expect(text).toMatch(/masqués +1/);
      expect(text).toMatch(/écarté +jusqu’au/);
      expect(text).toMatch(/signalé +nom « bob », table KRTL, le 2026-12-22 20:11 UTC/);
      expect(text).not.toMatch(/alice|Adversaire/);
    });

    it('dit quand seul le pseudo l’a désigné : n’importe qui peut porter celui-là', async () => {
      await seat(server, 'alice', 'bob');
      expect(run('compte', 'bob')).toContain('pas une preuve');
      expect(run('compte', 'u_bob')).not.toContain('pas une preuve');
      // Un pseudo peut avoir la forme de l'adresse d'un autre.
      server.users.updateProfile('u_bob', 'zoe@exemple.test', '⚡');
      expect(run('compte', 'zoe@exemple.test')).toContain('pas une preuve');
      server.users.updateProfile('u_alice', 'zoe@exemple.test', '⚡');
      expect(() => run('supprimer', 'zoe@exemple.test', '--confirmer', 'u_bob')).toThrow('2 comptes s’appellent');
      expect(server.users.get('u_bob')).not.toBeNull();
    });

    it('ne supprime rien tant que son identifiant n’est pas retapé', async () => {
      await seat(server, 'alice', 'bob');
      server.users.updateProfile('u_bob', 'Joueur 12', '⚡');
      finished('WXYZ', 34);
      expect(() => run('supprimer')).toThrow('supprimer <compte>');
      expect(() => run('supprimer', 'Joueur', '12')).toThrow(/^Rien n’est supprimé\.[^]*u_bob[^]*--confirmer/);
      expect(() => run('supprimer', 'u_bob')).toThrow('Rien n’est supprimé');
      expect(() => run('supprimer', 'u_bob', '--confirmer')).toThrow('Rien n’est supprimé');
      expect(() => run('supprimer', 'Joueur', '12', '--confirmer', 'u_alice')).toThrow('n’est pas celui');
      expect(() => run('supprimer', 'Joueur', '12', '--confirmer', 'Joueur 12')).toThrow('n’est pas celui');
      expect(server.users.get('u_bob')).not.toBeNull();
      expect(server.users.get('u_alice')).not.toBeNull();
    });

    it('le supprime comme il l’aurait fait lui-même : sa table le voit partir, ses onglets se ferment', async () => {
      const { players, room } = await seat(server, 'alice', 'bob', 'carl');
      room.state.players.forEach((p, i) => Object.assign(p, { finishRank: i + 1, totalScore: i }));
      recordGameOver(server.users, room);
      server.users.moderation.setEditor('u_bob');
      const closed = new Promise((resolve) => players[1].socket.once('disconnect', resolve));

      expect(run('supprimer', 'bob', '--confirmer', 'u_bob')).toMatch(/^« bob » \(u_bob\) est supprimé\.[^]*Personne n’est prévenu/);
      await closed;
      expect(server.users.get('u_bob')).toBeNull();
      const seen = await players[0].nextView((view) => view.players[1]!.id !== 'u_bob');
      expect(JSON.stringify(seen)).not.toContain('bob');
      expect(JSON.stringify(server.users.getHistory('u_alice'))).not.toContain('bob');
      expect(() => run('compte', 'bob')).toThrow('Aucun compte');
    });
  });

  it('refuse sans rien faire ce qu’elle ne comprend pas', async () => {
    await seat(server, 'alice', 'bob');
    expect(() => run('photo', 'u_personne')).toThrow('Aucun joueur');
    expect(() => run('photo')).toThrow('photo <joueur>');
    expect(() => run('pseudo', 'u_bob')).toThrow('pseudo <joueur>');
    expect(() => run('pseudo', 'u_bob', '\u200b')).toThrow('pseudo refusé');
    expect(() => run('effacer-tout')).toThrow('signalements');
    expect(server.users.get('u_bob')!.pseudo).toBe('bob');
    expect(run('aide')).toContain('classer <joueur>');
  });
});

describe('la commande, lancée à côté du serveur en marche', () => {
  let dir: string;
  let dbPath: string;
  beforeEach(() => {
    dir = mkdtempSync(path(tmpdir(), 'zapzap-admin-'));
    dbPath = path(dir, 'zapzap.db');
  });
  afterEach(() => {
    killServers();
    rmSync(dir, { recursive: true, force: true });
  });

  const command = (...args: string[]) =>
    new Promise<{ status: number | null; out: string; err: string }>((resolve) => {
      const child = spawn(process.execPath, ['deploy/moderation.mjs', ...args], { env: { ...process.env, DB_PATH: dbPath } });
      let [out, err] = ['', ''];
      child.stdout.on('data', (chunk) => (out += chunk));
      child.stderr.on('data', (chunk) => (err += chunk));
      child.once('close', (status) => resolve({ status, out, err }));
    });

  it('agit sur le processus en cours, par une porte que lui seul ouvre', async () => {
    const server = await startProcess({ DB_PATH: dbPath });
    const guest = await fetch(`${server.url}/api/guest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ pseudo: 'GrosMot', avatar: '🐺' }),
    });
    const { user, token } = (await guest.json()) as { user: { id: string }; token: string };
    const door = path(dir, 'admin.sock');
    expect(statSync(door).mode & 0o777).toBe(0o600);

    const listed = await command('signalements');
    expect(listed).toMatchObject({ status: 0, err: '' });
    expect(listed.out).toMatch(/^Aucun signalement à traiter\.\n\nPersonne n’est prévenu/);
    expect((await command('prevenir', 'GrosMot')).out).toMatch(/« GrosMot ».*\n.*aucun de ses appareils/);
    expect(await command('pseudo', user.id, 'Joueur 12')).toMatchObject({ status: 0 });
    const me = await fetch(`${server.url}/api/me`, { headers: { authorization: `Bearer ${token}` } });
    expect(await me.json()).toMatchObject({ user: { pseudo: 'Joueur 12' } });
    expect(await command('photo', 'u_personne')).toMatchObject({ status: 1, out: '' });
    expect((await command('compte', user.id)).out).toContain('Joueur 12');
    expect(await command('supprimer', 'Joueur 12')).toMatchObject({ status: 1, out: '' });
    expect(await command('supprimer', 'Joueur 12', '--confirmer', user.id)).toMatchObject({ status: 0, err: '' });
    expect((await fetch(`${server.url}/api/me`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(401);
    // Comme depuis l'application : une sauvegarde remise en service ne le ramènera pas.
    expect(readFileSync(path(dir, 'comptes-supprimes.txt'), 'utf8')).toMatch(/^\n\d{4}-\d{2}-\d{2} [0-9a-f]{32}$/);
    // Rien de tout cela n'est écrit au journal avec un nom.
    expect(server.output()).toContain('moderation');
    expect(server.output()).not.toMatch(/GrosMot|Joueur 12|u_personne/);
    expect(server.output()).not.toContain(user.id);

    expect(await server.stop('SIGTERM')).toBe(0);
    expect(existsSync(door)).toBe(false);
    const alone = await command('signalements');
    expect(alone.status).toBe(1);
    expect(alone.err).toContain('ne répond pas');
  }, 60_000);

  it('une porte laissée par une mort brutale ne gêne pas le démarrage suivant', async () => {
    const first = await startProcess({ DB_PATH: dbPath });
    await first.stop('SIGKILL');
    expect(existsSync(path(dir, 'admin.sock'))).toBe(true);
    await startProcess({ DB_PATH: dbPath });
    expect(await command('signalements')).toMatchObject({ status: 0 });
  }, 60_000);

  it('une porte qu’on ne peut pas ouvrir n’empêche pas de jouer', async () => {
    const taken = createServer().listen(path(dir, 'admin.sock'));
    await new Promise((resolve) => taken.once('listening', resolve));
    const server = await startProcess({ DB_PATH: dbPath });
    await vi.waitFor(() => expect(server.output()).toContain('admin.unavailable'));
    expect((await fetch(`${server.url}/api/health/live`)).status).toBe(200);
    // Celle de l'autre reste la sienne.
    expect(existsSync(path(dir, 'admin.sock'))).toBe(true);
    await new Promise((resolve) => taken.close(resolve));

    writeFileSync(path(dir, 'admin.sock'), 'pas une porte');
    const again = await startProcess({ DB_PATH: dbPath });
    await vi.waitFor(() => expect(again.output()).toContain('admin.unavailable'));
    expect(new Database(dbPath, { readonly: true }).pragma('integrity_check', { simple: true })).toBe('ok');
  }, 60_000);
});
