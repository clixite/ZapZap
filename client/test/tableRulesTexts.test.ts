import { describe, expect, it } from 'vitest';
import { DEFAULT_VARIANTS, type ZapVariants } from '@zapzap/shared';
import { CATALOGUES } from './catalogues';

/**
 * Les règles et le tutoriel disent les règles de la table.
 *
 * L'hôte peut changer le seuil d'annonce, la longueur et la couleur des suites,
 * le rebond et les jokers. Les textes récitaient les valeurs de référence : à
 * une table à sept points, le débutant apprenait une règle fausse.
 */
const texts = (locale: keyof typeof CATALOGUES, patch: Partial<ZapVariants> = {}) => {
  const t = CATALOGUES[locale];
  const variants = { ...DEFAULT_VARIANTS, ...patch };
  return {
    rules: t.rules.sections(variants).flatMap((s) => [s.title, ...s.body]).join('\n'),
    tutorial: [
      t.tutorial.turnBody(variants.minRun, variants.sameSuitRuns),
      t.tutorial.drawBody(variants.pickMiddle === true),
      t.tutorial.callBody(variants.zapThreshold),
    ].join('\n'),
  };
};

describe.each(Object.keys(CATALOGUES) as (keyof typeof CATALOGUES)[])('en %s', (locale) => {
  it('aucun seuil de 5 ne survit à une table réglée sur 7', () => {
    for (const text of Object.values(texts(locale, { zapThreshold: 7 }))) {
      expect(text).not.toMatch(/(?<![\d-])5(?!\d)/);
      expect(text).toMatch(/(?<!\d)7(?!\d)/);
    }
    for (const text of Object.values(texts(locale))) expect(text).toMatch(/(?<![\d-])5(?!\d)/);
  });

  it('la longueur et la couleur des suites suivent la table', () => {
    for (const key of ['rules', 'tutorial'] as const) {
      const seen = new Set<string>();
      for (const minRun of [2, 3] as const) {
        for (const sameSuitRuns of [true, false]) {
          const text = texts(locale, { minRun, sameSuitRuns })[key];
          expect(text).toContain(String(minRun));
          seen.add(text);
        }
      }
      expect(seen.size).toBe(4);
    }
  });

  it('la carte du milieu se prend, ou pas, selon la table', () => {
    for (const key of ['rules', 'tutorial'] as const) {
      const closed = texts(locale)[key].split('\n');
      const open = texts(locale, { pickMiddle: true })[key].split('\n');
      // Une phrase change, et une seule : celle qui dit où l'on repioche.
      expect(open.filter((line, i) => line !== closed[i])).toHaveLength(1);
      expect(open).toHaveLength(closed.length);
      expect(texts(locale, { pickMiddle: undefined })[key].split('\n')).toEqual(closed);
    }
    const { felt, parcours } = CATALOGUES[locale];
    expect(new Set([felt.onlyEnds, felt.anyCard, felt.pickOne, parcours.ruleAnyCard]).size).toBe(4);
  });

  it('le rebond ne s’explique que là où il existe', () => {
    expect(texts(locale).rules).toContain('25');
    expect(texts(locale, { rebound: false }).rules).not.toContain('25');
  });

  it('dit ce que font les jokers', () => {
    expect(CATALOGUES[locale].parcours.jokerRule).toContain('0');
  });
});
