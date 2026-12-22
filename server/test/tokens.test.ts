import jwt from 'jsonwebtoken';
import { describe, expect, it } from 'vitest';
import { signToken, verifyToken } from '../src/auth/tokens';
import { config } from '../src/config';

/**
 * Le jeton est la seule preuve d'identité d'un invité : celui qu'il garde sur
 * son téléphone doit rester lisible quelle que soit la version qui l'a signé.
 */
describe('le jeton d’un joueur', () => {
  it('signé par une version antérieure, se relit', () => {
    const old = jwt.sign({ sub: 'u_alice' }, config.jwtSecret, { expiresIn: '365d' });
    expect(verifyToken(old)).toBe('u_alice');
  });

  it('se relit par une version antérieure, si l’on doit y revenir', () => {
    expect(jwt.verify(signToken('u_alice'), config.jwtSecret)).toMatchObject({ sub: 'u_alice' });
  });

  it('ne vaut rien s’il est signé autrement, périmé, ou pas signé du tout', () => {
    const forged = [
      jwt.sign({ sub: 'u_alice' }, 'un autre secret'),
      jwt.sign({ sub: 'u_alice' }, config.jwtSecret, { expiresIn: -1 }),
      jwt.sign({ sub: 'u_alice' }, '', { algorithm: 'none' }),
      'pas un jeton',
    ];
    expect(forged.map(verifyToken)).toEqual([null, null, null, null]);
  });
});
