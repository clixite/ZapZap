import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_AVATAR } from '@zapzap/shared';
import { deleteAccount, mailEnabled, requestMagicLink, updateProfile, uploadPhoto } from '../api';
import { AccountCode } from '../components/AccountCode';
import { AvatarPicker } from '../components/AvatarPicker';
import { CardBackPicker } from '../components/CardBackPicker';
import { Centered } from '../components/Centered';
import { HiddenPlayers } from '../components/HiddenPlayers';
import { LocalePicker } from '../components/LocalePicker';
import { MyData } from '../components/MyData';
import { NotKept } from '../components/NotKept';
import { NotYet, WhyNotYet } from '../components/NotYet';
import { PushToggle } from '../components/PushToggle';
import { useHeldUntil } from '../hooks/useHeldUntil';
import { useTitle } from '../hooks/useTitle';
import { useT } from '../i18n';
import { errorText, type ErrorKey } from '../i18n/errors';
import { toAvatarPhoto } from '../photo';
import { say } from '../store/narrator';
import { useSession } from '../store/session';

/**
 * Le profil.
 *
 * Du plus courant au plus grave : l'identité (pseudo, avatar, photo), la
 * sauvegarde du compte par lien magique — c'est elle qui permet de retrouver ses
 * parties sur un autre appareil —, la copie de ses données, et la suppression, en
 * deux temps parce qu'elle emporte l'historique avec elle.
 *
 * `back` remplace le lien vers l'accueil quand le profil s'ouvre par-dessus une
 * table ou un salon : on y revient, on ne les quitte pas.
 */
export function Profile({ back }: { back?: React.ReactNode }) {
  const t = useT();
  useTitle(back ? null : t.profile.title);
  const user = useSession((s) => s.user);
  const setUser = useSession((s) => s.setUser);
  const [pseudo, setPseudo] = useState(user?.pseudo ?? '');
  const [avatar, setAvatar] = useState(user?.avatar ?? DEFAULT_AVATAR);
  /*
   * Le formulaire se remplit quand le compte arrive.
   *
   * Ouvrir `/profil` directement — depuis un signet, ou en rechargeant — rendait
   * l'écran une première fois sans compte : les champs naissaient vides et le
   * restaient, puisqu'un `useState` ne se réévalue pas. On voyait donc son
   * profil avec un pseudo effacé, ce qui donne surtout envie de le retaper.
   */
  const known = useRef<string | null>(null);
  if (user && known.current !== user.id) {
    known.current = user.id;
    if (user.pseudo !== pseudo) setPseudo(user.pseudo);
    if (user.avatar !== avatar) setAvatar(user.avatar);
  }
  const [saved, setSaved] = useState(false);
  /** Ce qui n'a pas abouti : le bouton concerné le dit, au lieu de ne rien faire. */
  const [failed, setFailed] = useState<'save' | 'photo' | null>(null);
  const [notDeleted, setNotDeleted] = useState<ErrorKey | null>(null);
  const held = useHeldUntil();
  const [email, setEmail] = useState('');
  const [mailState, setMailState] = useState<'idle' | 'sending' | 'sent' | string>('idle');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const deletion = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  /*
   * L'envoi d'e-mails n'est pas toujours configuré sur le serveur.
   *
   * Offrir un champ qui répondra « service indisponible » après coup fait
   * perdre son temps au joueur et ressemble à une panne. On demande d'abord,
   * et on n'affiche le bloc que s'il mène quelque part.
   */
  const [canMail, setCanMail] = useState<boolean | null>(null);
  useEffect(() => {
    let alive = true;
    void mailEnabled().then((yes) => alive && setCanMail(yes));
    return () => {
      alive = false;
    };
  }, []);

  if (!user) {
    return (
      <Centered>
        <Link to="/" className="flex min-h-11 items-center px-2 underline underline-offset-4">
          {t.history.home}
        </Link>
      </Centered>
    );
  }

  const save = async () => {
    const updated = await updateProfile(pseudo.trim() || user.pseudo, avatar);
    setFailed(updated ? null : 'save');
    if (updated) {
      setUser(updated);
      setSaved(true);
      say(t.profile.saved);
      setTimeout(() => setSaved(false), 2000);
    }
  };

  const sendPhoto = async (photo: string | null) => {
    const updated = await uploadPhoto(photo);
    setFailed(updated ? null : 'photo');
    if (updated) setUser(updated);
  };

  const pickPhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      await sendPhoto(await toAvatarPhoto(file));
    } catch {
      setFailed('photo'); // image illisible : on garde l'avatar, et on le dit
    }
  };

  const sendLink = async () => {
    if (!email.trim()) return;
    setMailState('sending');
    const error = await requestMagicLink(email.trim());
    setMailState(error ?? 'sent');
    if (!error) say(t.profile.linkSent);
  };

  const destroy = async () => {
    if (!confirmDelete) {
      setConfirmDelete(true);
      // Le bouton change de sens sous le doigt : qui ne voit pas doit l'entendre.
      say(t.profile.confirmDeleteFinal);
      return;
    }
    const error = await deleteAccount();
    setNotDeleted(error);
    if (!error) location.assign('/');
  };

  return (
    <div className="zz-safe mx-auto flex w-full max-w-md flex-col gap-6 pb-8">
      {back}
      <header>
        {!back && (
          <Link to="/" className="inline-flex min-h-11 items-center text-sm text-paper-300 underline underline-offset-4">
            {t.profile.back}
          </Link>
        )}
        <h1 className={`font-display text-3xl font-bold ${back ? '' : 'mt-3'}`}>{t.profile.title}</h1>
      </header>

      {/* Une adresse e-mail suffit à retrouver le compte : rien n'est perdu. */}
      {!user.email && <NotKept />}
      {held !== null && <WhyNotYet until={held} />}

      {/*
        La langue vit ici, en haut du profil : c'est l'écran où l'on va quand
        quelque chose ne va pas dans son compte, et une interface qu'on ne lit
        pas est le premier de ces problèmes.
      */}
      <LocalePicker />
      <CardBackPicker />
      <PushToggle />

      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            aria-label={t.profile.photoLabel}
            aria-describedby="photo-seen"
            className="relative h-16 w-16 shrink-0 overflow-hidden rounded-full bg-storm-700 text-3xl"
          >
            {user.photo ? (
              <img src={user.photo} alt="" className="h-full w-full object-cover" />
            ) : (
              <span className="flex h-full w-full items-center justify-center">{avatar}</span>
            )}
            <span className="absolute inset-x-0 bottom-0 bg-storm-950/70 py-0.5 text-center text-[9px] text-paper-100">
              {t.profile.photoBadge}
            </span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="user"
            className="hidden"
            onChange={(e) => void pickPhoto(e.target.files?.[0])}
          />
          <input
            value={pseudo}
            onChange={(e) => setPseudo(e.target.value)}
            maxLength={20}
            aria-label={t.profile.pseudoLabel}
            className="min-w-0 flex-1 rounded-xl bg-storm-800 px-4 py-3 text-lg"
          />
        </div>

        <p id="photo-seen" className="text-xs text-paper-300">
          {t.parcours.photoSeen}
        </p>

        {user.photo && (
          <button
            type="button"
            onClick={() => void sendPhoto(null)}
            className="min-h-11 self-start text-xs text-paper-300 underline underline-offset-2"
          >
            {t.profile.removePhoto}
          </button>
        )}
        {failed === 'photo' && <Failed />}

        <AvatarPicker
          avatar={avatar}
          label={t.profile.avatarGroup}
          nameOf={t.profile.avatarNamed}
          onChange={setAvatar}
        />

        <button
          type="button"
          onClick={() => void save()}
          className="rounded-xl bg-volt-500 py-3 font-display font-bold text-storm-950"
        >
          {saved ? t.profile.saved : t.profile.save}
        </button>
        {failed === 'save' && <Failed />}
      </section>

      <HiddenPlayers />

      <AccountCode user={user} canMail={canMail !== false} />

      {(canMail !== false || user.email) && (
      <section className="flex flex-col gap-2 rounded-2xl bg-storm-800/70 p-4">
        <h2 className="font-display text-lg font-bold">{t.profile.saveAccount}</h2>
        {user.email ? (
          <p className="text-sm text-paper-300">
            {t.profile.linkedTo} <strong className="text-paper-100">{user.email}</strong>.{' '}
            {t.profile.linkedDetail}
          </p>
        ) : (
          <>
            <p className="text-sm text-paper-300">
              {t.profile.noEmail}
            </p>
            {held !== null ? (
              <NotYet until={held} />
            ) : (
            <div className="flex gap-2">
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t.profile.emailPlaceholder}
                aria-label={t.profile.emailLabel}
                className="min-w-0 flex-1 rounded-xl bg-storm-900 px-4 py-3"
              />
              <button
                type="button"
                onClick={() => void sendLink()}
                disabled={mailState === 'sending' || !email.trim()}
                className="shrink-0 rounded-xl bg-volt-500 px-4 font-display font-bold text-storm-950 disabled:opacity-40"
              >
                {t.profile.send}
              </button>
            </div>
            )}
            {mailState === 'sent' && (
              <p className="text-sm text-success">
                {t.profile.linkSent}
              </p>
            )}
            {mailState !== 'idle' && mailState !== 'sending' && mailState !== 'sent' && (
              <p role="alert" className="text-sm text-danger">
                {mailState}
              </p>
            )}
          </>
        )}
      </section>
      )}

      <MyData />

      <section className="flex flex-col gap-2 rounded-2xl border border-danger/40 p-4">
        {/* Un cran plus grand : écran couché, ce rouge passe dans le halo du fond, trop peu contrasté pour un petit titre. */}
        <h2 className="font-display text-xl font-bold text-danger">{t.profile.redZone}</h2>
        <p className="text-sm text-paper-300">
          {t.profile.deleteWarning}
        </p>
        <button
          ref={deletion}
          type="button"
          aria-describedby={held === null ? undefined : 'delete-wait'}
          disabled={held !== null}
          onClick={() => void destroy()}
          className={`rounded-xl py-3 font-display font-bold disabled:opacity-40 ${
            confirmDelete ? 'bg-danger-solid text-white' : 'bg-storm-800 text-danger'
          }`}
        >
          {confirmDelete ? t.profile.confirmDeleteFinal : t.profile.danger}
        </button>
        {held !== null && <NotYet id="delete-wait" until={held} />}
        {notDeleted && <Failed why={notDeleted} />}
        {confirmDelete && (
          <button
            type="button"
            onClick={() => {
              deletion.current?.focus();
              setConfirmDelete(false);
            }}
            className="min-h-11 text-sm text-paper-300 underline underline-offset-2"
          >
            {t.profile.keepMyAccount}
          </button>
        )}
      </section>
    </div>
  );
}

/** Sans raison connue, la phrase neutre : hors ligne, la faute n'est pas au serveur. */
function Failed({ why }: { why?: ErrorKey }) {
  const t = useT();
  return (
    <p role="alert" className="text-center text-sm text-danger">
      {why ? errorText(why) : t.session.unknownError}
    </p>
  );
}
