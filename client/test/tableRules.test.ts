import { describe, expect, it } from 'vitest';
import { DEFAULT_VARIANTS } from '@zapzap/shared';
import { fr } from '../src/i18n/locales/fr';
import { rulesSummary } from '../src/tableRules';

/**
 * Le résumé des règles au salon.
 *
 * Les réglages sont repliés : cette ligne est tout ce qu'on en voit avant le
 * coup d'envoi. Un écart aux règles de référence qui n'y figure pas est un
 * écart que la table découvre en jouant.
 */
const table = (patch: Partial<typeof DEFAULT_VARIANTS> = {}) =>
  rulesSummary(fr, {
    variants: { ...DEFAULT_VARIANTS, ...patch },
    pace: 'live',
    visibility: 'private',
  });

describe('le résumé des règles', () => {
  it('dit l’essentiel aux réglages de référence, sans détailler ce qui va de soi', () => {
    expect(table()).toEqual(['Annonce à 5 points ou moins', 'Suites dès 3 cartes, même couleur', 'En direct', 'Sur code']);
  });

  it('montre chaque écart', () => {
    expect(table({ zapThreshold: 7 })).toContain('Annonce à 7 points ou moins');
    expect(table({ minRun: 2, sameSuitRuns: false })).toContain('Suites dès 2 cartes, toutes couleurs');
    expect(table({ jokers: true })).toContain('Avec jokers');
    expect(table({ rebound: false })).toContain('Sans rebond');
    expect(table({ pickMiddle: true })).toContain('Toute carte d’une suite se prend');
  });

  it('ne dit rien du milieu des suites à une table d’avant ce réglage', () => {
    expect(table({ pickMiddle: undefined })).toEqual(table());
  });

  it('suit le rythme et l’ouverture de la table', () => {
    const summary = rulesSummary(fr, { variants: DEFAULT_VARIANTS, pace: 'async', visibility: 'public' });
    expect(summary).toEqual(expect.arrayContaining(['Chacun son heure', 'Tout le monde']));
  });
});
