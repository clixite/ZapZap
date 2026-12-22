import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_VARIANTS } from '@zapzap/shared';
import { LOCALES, setLocale, t } from '../src/i18n';
import { sharedWinLine } from '../src/sharedWin';

const table = (...ranks: number[]) =>
  ['Bob', 'Chloé', 'Volt', 'Zoé', 'Ana'].slice(0, ranks.length).map((pseudo, i) => ({ id: `p${i}`, pseudo, finishRank: ranks[i] }));

describe('une victoire partagée se dit', () => {
  afterEach(() => setLocale('fr'));

  it('à celui qui gagne, avec qui ; aux autres, qui l’emporte', () => {
    expect(sharedWinLine(table(1, 1, 3), 'p0')).toBe('Vous gagnez à égalité avec Chloé');
    expect(sharedWinLine(table(1, 1, 3), 'p2')).toBe('Bob et Chloé l’emportent');
    expect(sharedWinLine(table(1, 1, 1, 1, 5), 'p1')).toBe('Vous gagnez à égalité avec Bob, Volt et Zoé');
    expect(sharedWinLine(table(1, 1, 1, 4), 'p3')).toBe('Bob, Chloé et Volt l’emportent');
  });

  it('sans « vous » sur la carte à partager', () => {
    expect(sharedWinLine(table(1, 1, 3))).toBe('Bob et Chloé l’emportent');
  });

  it('mais pas quand un seul gagne, ni pour une égalité plus bas', () => {
    expect(sharedWinLine(table(1, 2, 3), 'p0')).toBeNull();
    expect(sharedWinLine(table(1, 2, 2), 'p1')).toBeNull();
  });

  it.each([...LOCALES])('dans chaque langue, règle comprise — %s', async (locale) => {
    await setLocale(locale);
    const mine = sharedWinLine(table(1, 1, 1, 4), 'p0')!;
    const theirs = sharedWinLine(table(1, 1, 1, 4), 'p3')!;
    for (const name of ['Chloé', 'Volt']) expect(mine).toContain(name);
    expect(mine).not.toContain('Bob');
    for (const name of ['Bob', 'Chloé', 'Volt']) expect(theirs).toContain(name);
    if (locale !== 'fr') {
      const here = t();
      await setLocale('fr');
      expect(here.gameOver.sharedWin).not.toBe(t().gameOver.sharedWin);
      // La règle se lit là où l'on apprend comment la partie finit.
      expect(here.rules.sections(DEFAULT_VARIANTS)[0]!.body[1]).toMatch(/100.*\. .*\. .*\.$/s);
    }
  });
});
