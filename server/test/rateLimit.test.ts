import { describe, expect, it } from 'vitest';
import { addressKey, GUEST_BURST, GUESTS_PER_MINUTE, GuestQuota, RateLimiter } from '../src/rateLimit';

describe('seau de jetons', () => {
  it('laisse passer la rafale initiale puis bloque', () => {
    const limiter = new RateLimiter(3, 1);
    const t = 1_000_000;
    expect(limiter.allow('a', t)).toBe(true);
    expect(limiter.allow('a', t)).toBe(true);
    expect(limiter.allow('a', t)).toBe(true);
    expect(limiter.allow('a', t)).toBe(false);
  });

  it('rend des jetons au fil du temps', () => {
    const limiter = new RateLimiter(2, 1);
    const t = 1_000_000;
    limiter.allow('a', t);
    limiter.allow('a', t);
    expect(limiter.allow('a', t)).toBe(false);
    // Une seconde plus tard, un jeton est revenu.
    expect(limiter.allow('a', t + 1_000)).toBe(true);
    expect(limiter.allow('a', t + 1_000)).toBe(false);
  });

  it('ne dépasse jamais le plafond, même après une longue absence', () => {
    const limiter = new RateLimiter(2, 1);
    const t = 1_000_000;
    limiter.allow('a', t);
    // Une heure d'inactivité ne donne pas droit à 3600 appels d'un coup.
    expect(limiter.allow('a', t + 3_600_000)).toBe(true);
    expect(limiter.allow('a', t + 3_600_000)).toBe(true);
    expect(limiter.allow('a', t + 3_600_000)).toBe(false);
  });

  it('sépare les clés : un abuseur ne bloque pas les autres', () => {
    const limiter = new RateLimiter(1, 0.1);
    const t = 1_000_000;
    expect(limiter.allow('abuseur', t)).toBe(true);
    expect(limiter.allow('abuseur', t)).toBe(false);
    expect(limiter.allow('honnête', t)).toBe(true);
  });

  it('oublie les seaux redevenus pleins : pas de fuite mémoire', () => {
    const limiter = new RateLimiter(2, 1);
    const t = 1_000_000;
    for (let i = 0; i < 100; i++) limiter.allow(`visiteur-${i}`, t);
    expect(limiter.size()).toBe(100);
    // Dix minutes plus tard, tous les seaux sont pleins : le balayage (déclenché
    // par un nouvel appel) les oublie.
    limiter.allow('nouveau', t + 600_000);
    expect(limiter.size()).toBeLessThanOrEqual(2);
  });
});

describe('clé d’adresse', () => {
  it('garde une IPv4 telle quelle, même présentée en IPv6', () => {
    expect(addressKey('192.0.2.7')).toBe('192.0.2.7');
    expect(addressKey('::ffff:192.0.2.7')).toBe('192.0.2.7');
  });

  it('compte un réseau IPv6 comme un seul visiteur', () => {
    const home = addressKey('2001:db8:1:2::1');
    expect(addressKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBe(home);
    expect(addressKey('2001:0DB8:0001:0002::ffff')).toBe(home);
    expect(addressKey('2001:db8:1:3::1')).not.toBe(home);
    // Les zéros abrégés au milieu du préfixe se redéplient.
    expect(addressKey('2001:db8::1')).toBe(addressKey('2001:db8:0:0:9::'));
    expect(addressKey('::1')).toBe(addressKey('::2'));
  });

  it('ne tombe pas sur une adresse absente ou illisible', () => {
    expect(addressKey(undefined)).toBe('inconnue');
    expect(addressKey('n’importe quoi')).toBe('n’importe quoi');
  });
});

describe('création de comptes', () => {
  const t = 1_000_000;
  const address = (i: number) => `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;

  it('laisse entrer cinq mille joueurs au même instant, et cinq mille autres derrière', () => {
    const quota = new GuestQuota();
    for (let i = 0; i < 10_000; i++) expect(quota.blockedBy(address(i), t)).toBeNull();
  });

  it('plafonne une boucle lancée depuis autant d’adresses qu’on veut', () => {
    const quota = new GuestQuota();
    let created = 0;
    // Cinquante tentatives par seconde pendant une heure, jamais deux fois la même adresse.
    for (let second = 0; second < 3_600; second++) {
      for (let i = 0; i < 50; i++) {
        if (quota.blockedBy(address(second * 50 + i), t + second * 1_000) === null) created += 1;
      }
    }
    expect(created).toBeLessThanOrEqual(GUEST_BURST + 60 * GUESTS_PER_MINUTE);
    expect(created).toBeGreaterThan(GUEST_BURST);
  });

  it('ne laisse pas une seule adresse entamer la part des autres', () => {
    const quota = new GuestQuota();
    for (let i = 0; i < 50_000; i++) quota.blockedBy('192.0.2.1', t);
    expect(quota.blockedBy('192.0.2.1', t)).toBe('adresse');
    let others = 0;
    for (let i = 0; i < GUEST_BURST; i++) if (quota.blockedBy(address(i), t) === null) others += 1;
    expect(others).toBe(GUEST_BURST - 30);
  });
});
