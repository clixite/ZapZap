import { useState } from 'react';
import { useLocale, useT } from '../i18n';
import { inviteUrl } from '../invite';
import { say } from '../store/narrator';
import { Button, buttonClass } from './Button';

/**
 * Inviter, par le canal que la tablée utilise déjà.
 *
 * Le partage natif est le meilleur chemin quand il existe, mais un bouton
 * WhatsApp direct convertit mieux qu'un menu système : c'est là que vivent les
 * groupes de famille et d'amis, le public exact du jeu.
 */
export function InviteButtons({ code }: { code: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState(false);
  const url = inviteUrl(location.origin, code, useLocale());
  const text = t.invite.text(code);
  const message = `${text} — ${url}`;

  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent);
  // iOS et Android ne s'accordent pas sur le séparateur du corps de SMS.
  const smsHref = isIos ? `sms:&body=${encodeURIComponent(message)}` : `sms:?body=${encodeURIComponent(message)}`;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setRefused(false);
      setCopied(true);
      say(t.invite.copied);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Le navigateur d'une messagerie refuse souvent le presse-papiers. On
      // montre le lien, déjà sélectionné : il se copie alors à la main.
      setRefused(true);
    }
  };

  // Le système ajoute lui-même `url` au message : l'y écrire aussi l'enverrait deux fois.
  const nativeShare = async () => {
    await navigator.share?.({ title: 'ZapZap', text, url }).catch(() => {});
  };

  return (
    <div className="flex flex-wrap justify-center gap-2">
      <a
        href={`https://wa.me/?text=${encodeURIComponent(message)}`}
        target="_blank"
        rel="noreferrer"
        className={buttonClass({ tone: 'secondary', size: 'sm' })}
      >
        {t.invite.whatsapp}
      </a>
      <a href={smsHref} className={buttonClass({ tone: 'secondary', size: 'sm' })}>
        {t.invite.sms}
      </a>
      {typeof navigator.share === 'function' && (
        <Button tone="secondary" size="sm" onClick={() => void nativeShare()}>
          {t.invite.share}
        </Button>
      )}
      <Button tone="secondary" size="sm" onClick={() => void copy()}>
        {copied ? t.invite.copied : t.invite.copy}
      </Button>
      {refused && (
        <input
          readOnly
          autoFocus
          value={url}
          aria-label={t.invite.copy}
          onFocus={(e) => e.currentTarget.select()}
          className="min-h-11 w-full rounded-xl bg-storm-950/60 px-3 text-center text-sm"
        />
      )}
    </div>
  );
}
