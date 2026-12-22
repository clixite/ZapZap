import { describe, expect, it } from 'vitest';
import { readCode } from '../src/invite';

describe('le code saisi à l’accueil', () => {
  it('garde quatre lettres, quoi qu’on tape autour', () => {
    expect(readCode('krtl')).toBe('KRTL');
    expect(readCode('k-r t l')).toBe('KRTL');
    expect(readCode('KR7L')).toBe('KRL');
    expect(readCode('KRTLX')).toBe('KRTL');
  });

  it('retrouve le code dans ce qu’on colle depuis une messagerie', () => {
    expect(readCode('https://exemple.test/j/krtl')).toBe('KRTL');
    expect(readCode('https://exemple.test/j/KRTL?l=nl')).toBe('KRTL');
    expect(readCode('Rejoins ma partie de ZapZap ⚡ Code KRTL — https://exemple.test/j/KRTL')).toBe('KRTL');
    expect(readCode('Code KRTL')).toBe('KRTL');
  });
});
