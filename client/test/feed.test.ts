import { afterEach, expect, it } from 'vitest';
import type { GameView } from '@zapzap/shared';
import { eventText } from '../src/components/LiveFeedback';
import { LOCALES, setLocale, t } from '../src/i18n';

/** Partir et être exclu ne se confondent dans aucune langue. */
afterEach(() => setLocale('fr', false));

const view = { you: 'moi', players: [{ id: 'bob', pseudo: 'Bob' }] } as unknown as GameView;

it.each(LOCALES)('%s : une exclusion se dit, et autrement qu’un départ', async (locale) => {
  await setLocale(locale, false);
  const said = (type: 'player-expelled' | 'player-left') => eventText({ type, playerId: 'bob', pseudo: 'Bob' }, view);
  expect(said('player-expelled')).toContain('Bob');
  expect(said('player-expelled')).not.toBe(said('player-left'));

  const { table, gameOver, lobby, home, errors } = t();
  expect(new Set([table.expelled, table.left, table.eliminated]).size).toBe(3);
  expect(new Set([table.wasExpelled, table.hasLeft, table.isEliminated]).size).toBe(3);
  expect(gameOver.expelledSuffix).not.toBe(gameOver.outSuffix);
  // La durée est écrite dans les textes : elle doit y être la bonne partout.
  for (const text of [lobby.asyncRule, errors.EXPELLED, home.expelled('ABCD')]) expect(text).toMatch(/\b24\b/);
  expect(home.expelled('ABCD')).toContain('ABCD');
  expect(home.endedByExpulsion('ABCD', 'Bob')).toMatch(/ABCD.*Bob/);
  expect(table.playBefore('mar. 14:32')).toContain('mar. 14:32');
  expect(table.hasUntil('Bob', 'mar. 14:32')).toMatch(/Bob.*mar\. 14:32/);
});
