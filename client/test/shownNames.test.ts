import { afterEach, describe, expect, it } from 'vitest';
import { HIDDEN_AVATAR, type GameView, type Player } from '@zapzap/shared';
import { LOCALES, setLocale, t } from '../src/i18n';
import { neutralEvent, neutralView, shownPseudo } from '../src/shownNames';

const seat = (id: string, pseudo: string, more: Partial<Player> = {}) =>
  ({ id, pseudo, avatar: '🦊', photo: `/photo/${id}`, ...more }) as Player;
const view = (...players: Player[]) => ({ code: 'ABCD', you: 'u_a', players }) as GameView;
const nobody = new Set<string>();
const names = (shown: GameView) => shown.players.map((p) => p.pseudo);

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
    const shown = neutralView(view(seat('u_a', 'Alice'), seat('u_x', '—', { deleted: true })), nobody);
    expect(names(shown)).toEqual(['Alice', t().table.deletedPlayer]);
    const untouched = view(seat('u_a', 'Alice'), seat('u_b', '—'));
    expect(neutralView(untouched, nobody)).toBe(untouched);
  });

  it('l’est aussi à l’annonce de son départ', () => {
    const shown = neutralView(view(seat('u_a', 'Alice'), seat('u_x', '—', { deleted: true })), nobody);
    const leaving = (playerId: string, pseudo: string) =>
      neutralEvent({ type: 'player-left', playerId, pseudo }, shown, nobody);
    expect(leaving('u_x', '—')).toMatchObject({ pseudo: t().table.deletedPlayer });
    expect(leaving('u_a', 'Alice')).toMatchObject({ pseudo: 'Alice' });
  });
});

describe('un joueur que j’ai masqué', () => {
  const table = view(seat('u_a', 'Alice'), seat('u_b', 'Grossier'), seat('u_c', 'Chloé'), seat('u_d', 'Pénible'));

  it('perd son nom, son avatar et sa photo ; les autres les gardent', () => {
    const [alice, hidden, chloe] = neutralView(table, new Set(['u_b'])).players;
    expect(hidden).toMatchObject({ id: 'u_b', pseudo: 'Masqué', avatar: HIDDEN_AVATAR, photo: null });
    expect([alice, chloe]).toEqual([table.players[0], table.players[2]]);
  });

  it('ne se confond pas avec un autre, et garde son numéro quand on en masque un de plus', () => {
    expect(names(neutralView(table, new Set(['u_d'])))).toEqual(['Alice', 'Grossier', 'Chloé', 'Masqué']);
    expect(names(neutralView(table, new Set(['u_d', 'u_b'])))).toEqual(['Alice', 'Masqué 2', 'Chloé', 'Masqué']);
  });

  it('ne laisse pas passer son nom quand il arrive, part ou se fait exclure', () => {
    const hidden = new Set(['u_d', 'u_b']);
    const shown = neutralView(table, hidden);
    for (const type of ['player-joined', 'player-left', 'player-expelled'] as const) {
      expect(neutralEvent({ type, playerId: 'u_b', pseudo: 'Grossier' }, shown, hidden)).toMatchObject({ pseudo: 'Masqué 2' });
      expect(neutralEvent({ type, playerId: 'u_c', pseudo: 'Chloé' }, shown, hidden)).toMatchObject({ pseudo: 'Chloé' });
    }
    // Il s'assoit : l'annonce précède la vue où il figure.
    expect(neutralEvent({ type: 'player-joined', playerId: 'u_b', pseudo: 'Grossier' }, null, hidden)).toMatchObject({ pseudo: 'Masqué' });
  });

  it('ne peut plus réagir sous mes yeux', () => {
    const hidden = new Set(['u_b']);
    expect(neutralEvent({ type: 'emote', playerId: 'u_b', emote: 'wow' }, table, hidden)).toBeNull();
    expect(neutralEvent({ type: 'emote', playerId: 'u_c', emote: 'wow' }, table, hidden)).not.toBeNull();
  });

  it('un compte supprimé depuis reste un compte supprimé', () => {
    const shown = neutralView(view(seat('u_a', 'Alice'), seat('u_b', '—', { deleted: true })), new Set(['u_b']));
    expect(names(shown)).toEqual(['Alice', t().table.deletedPlayer]);
  });

  it('se lit de même dans les listes que le serveur a déjà neutralisées', () => {
    expect(shownPseudo({ pseudo: '—', hidden: true })).toBe('Masqué');
  });
});
