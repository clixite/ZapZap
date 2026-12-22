import type { ModerationRepo } from '../db/moderation.repo';
import { describeError, log } from '../log';
import { reportMessage } from './messages';
import type { PushService } from './push';

/**
 * « Un signalement à traiter », au compte que l'éditeur a désigné (voir admin.ts).
 *
 * On regarde chaque minute au lieu d'envoyer au moment du signalement : un
 * appareil qui vient de sonner, un réseau en panne ou un redémarrage ne font
 * alors rien perdre, et ce qui arrive pendant l'heure de silence s'annonce à sa
 * fin. Une seule lecture, sur les seuls signalements qui attendent.
 */
const EVERY_MS = 60_000;
const QUIET_MS = 60 * 60_000;

/** Rend de quoi l'arrêter avant de fermer la base. */
export function startReportNotice(push: PushService, moderation: ModerationRepo): () => void {
  let stopped = false;

  const check = async (): Promise<void> => {
    const now = Date.now();
    const editor = moderation.editorToTell(now, QUIET_MS);
    if (!editor) return;
    // Sans rappel : rien ne part tant que l'appareil se tait, et l'on redemande dans une minute.
    const sent = await push.notify(editor, reportMessage);
    if (sent > 0 && !stopped) moderation.editorTold(editor, now);
  };

  let timer: ReturnType<typeof setTimeout>;
  const plan = (): void => {
    timer = setTimeout(() => {
      check()
        .catch((error) => log('error', 'report.notice_failed', describeError(error)))
        .finally(() => {
          if (!stopped) plan();
        });
    }, EVERY_MS);
    timer.unref?.();
  };
  plan();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
