import { afterEach, describe, expect, it } from 'vitest';
import type { GameView, Player } from '@zapzap/shared';
import { nameDeletedPlayers, nameLeaver, shownPseudo } from '../src/deletedPlayer';
import { LOCALES, setLocale, t } from '../src/i18n';

const seat = (id: string, pseudo: string, deleted?: boolean) => ({ id, pseudo, deleted }) as Player;
const view = (...players: Player[]) => ({ code: 'ABCD', players }) as GameView;

describe('un joueur dont le compte est supprimé', () => {
  afterEach(() => setLocale('fr'));

  it('porte un nom neutre, dans la langue de l’écran', async () => {
    const names = new Set<string>();
    for (const locale of LOCALES) {
      await setLocale(locale);
      const name = shownPseudo({ pseudo: '—', deleted: true });
      expect(name).not.toBe('—');
      names.add(name);
    }
    expect(names.size).toBe(LOCALES.length);
  });

  it('est renommé dans la vue entière, et lui seul', () => {
    const shown = nameDeletedPlayers(view(seat('u_a', 'Alice'), seat('u_x', '—', true)));
    expect(shown.players.map((p) => p.pseudo)).toEqual(['Alice', t().table.deletedPlayer]);
    const untouched = view(seat('u_a', 'Alice'), seat('u_b', '—'));
    expect(nameDeletedPlayers(untouched)).toBe(untouched);
  });

  it('l’est aussi à l’annonce de son départ', () => {
    const shown = nameDeletedPlayers(view(seat('u_a', 'Alice'), seat('u_x', '—', true)));
    const leaving = (playerId: string, pseudo: string) => nameLeaver({ type: 'player-left', playerId, pseudo }, shown);
    expect(leaving('u_x', '—')).toMatchObject({ pseudo: t().table.deletedPlayer });
    expect(leaving('u_a', 'Alice')).toMatchObject({ pseudo: 'Alice' });
  });
});
