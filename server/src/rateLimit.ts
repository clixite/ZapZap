import { isIPv6 } from 'node:net';

/**
 * Limitation de débit, en mémoire.
 *
 * Un seau de jetons par clé (adresse IP, socket…) : chaque appel consomme un
 * jeton, le seau se remplit au fil de l'eau. C'est volontairement simple — le
 * jeu tient sur un seul processus, et l'objectif n'est pas de résister à une
 * attaque distribuée (c'est le rôle du proxy en amont) mais d'empêcher qu'un
 * client emballé ou malveillant ne monopolise la table : création de comptes en
 * boucle, spam d'émotes, rafale d'actions de jeu.
 */

interface Bucket {
  tokens: number;
  last: number;
}

export class RateLimiter {
  private buckets = new Map<string, Bucket>();
  private lastSweep = 0;

  constructor(
    /** Jetons disponibles au départ, et plafond du seau. */
    private capacity: number,
    /** Jetons rendus par seconde. */
    private refillPerSecond: number,
  ) {}

  /** Consomme un jeton. `false` = trop d'appels, rejeter celui-ci. */
  allow(key: string, now = Date.now()): boolean {
    this.sweep(now);
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { tokens: this.capacity, last: now };
      this.buckets.set(key, bucket);
    }
    const elapsed = (now - bucket.last) / 1000;
    bucket.tokens = Math.min(this.capacity, bucket.tokens + elapsed * this.refillPerSecond);
    bucket.last = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  /** Cet appel-là ne devait pas compter : on le rend. */
  giveBack(key: string): void {
    const bucket = this.buckets.get(key);
    if (bucket) bucket.tokens = Math.min(this.capacity, bucket.tokens + 1);
  }

  /**
   * Oublie les seaux redevenus pleins, au plus une fois par minute.
   *
   * Sans ce ménage, chaque visiteur laisserait une entrée pour toujours — une
   * fuite lente mais certaine sur un serveur qui tourne des mois.
   */
  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    const fullAfter = (this.capacity / this.refillPerSecond) * 1000;
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.last > fullAfter) this.buckets.delete(key);
    }
  }

  /** Nombre de seaux suivis — pour les tests. */
  size(): number {
    return this.buckets.size;
  }
}

/**
 * La clé sous laquelle compter un visiteur.
 *
 * En IPv6, un abonné ne reçoit pas une adresse mais un réseau entier (/64), et
 * son téléphone en change de lui-même tous les jours : compter par adresse
 * complète reviendrait à ne pas compter. On garde donc les quatre premiers
 * groupes. Une IPv4 présentée en IPv6 (`::ffff:192.0.2.1`) redevient elle-même,
 * sinon toutes les IPv4 du monde partageraient un seul seau.
 */
export function addressKey(ip: string | undefined): string {
  if (!ip) return 'inconnue';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!isIPv6(ip)) return ip;
  const [head = '', tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  const network = [...left, ...new Array<string>(zeros).fill('0'), ...right].slice(0, 4);
  return `${network.map((group) => parseInt(group, 16).toString(16)).join(':')}::/64`;
}

/**
 * Signalements par compte : dix d'un coup, soit une tablée de deux fois cinq
 * adversaires, puis un toutes les dix minutes. Chacun est une ligne en base et
 * une lecture pour l'éditeur.
 */
export const REPORT_BURST = 10;
export const REPORTS_PER_SECOND = 1 / 600;

/** Deux cents joueurs derrière la même adresse, qui découvrent chacun une table de six. */
export const PHOTO_BURST = 200 * 6;
/** Ensuite, quarante images par seconde et par adresse. */
export const PHOTOS_PER_SECOND = 40;

/**
 * Le débit des photos.
 *
 * **Les télécharger** se compte par adresse, et par elle seule : c'est un `<img>`
 * qui demande, il ne dit pas quel compte regarde. Compter par photo reviendrait à
 * laisser n'importe qui effacer un visage pour tous les autres. Le navigateur
 * garde chaque image une semaine : personne n'approche du plafond en jouant, même dans
 * une école ou derrière l'adresse partagée d'un opérateur mobile.
 *
 * **En envoyer** se compte par compte (voir `profileLimiter` dans app.ts), puis
 * par adresse : 120 d'un coup, puis une par seconde.
 */
export class PhotoQuota {
  private downloads = new RateLimiter(PHOTO_BURST, PHOTOS_PER_SECOND);
  private uploads = new RateLimiter(120, 1);

  mayDownload(ip: string | undefined): boolean {
    return this.downloads.allow(addressKey(ip));
  }

  mayUpload(ip: string | undefined): boolean {
    return this.uploads.allow(addressKey(ip));
  }
}

/** Deux fois la cible : cinq mille joueurs qui arrivent ensemble, avec de la marge. */
export const GUEST_BURST = 10_000;
/** Ensuite, cent vingt comptes par minute, toutes adresses confondues. */
export const GUESTS_PER_MINUTE = 120;

/**
 * La création de comptes : un plafond par adresse, un autre pour tout le monde.
 *
 * **Par adresse** : 30 d'un coup, puis un toutes les vingt secondes. Une adresse
 * n'est pas une personne : derrière la box d'un café, d'une école ou d'une
 * famille, tout le monde partage la même. Dix d'un coup — la valeur d'origine —
 * refusait le compte au onzième joueur d'une soirée, sans dire pourquoi. Trente
 * laisse passer une tablée entière et arrête toujours net une boucle.
 *
 * **Pour tout le monde** : ce que le premier ne borne pas, c'est le nombre
 * d'adresses. Chaque compte est une ligne en base ; à 120 par minute, 172 800
 * par jour, elle ne peut pas croître plus vite que le ménage quotidien ne la
 * vide (voir db/guestPurge.ts). Ceux qui ont déjà un compte ne passent pas ici :
 * plafond atteint, ils jouent comme si de rien n'était.
 */
export class GuestQuota {
  private perAddress = new RateLimiter(30, 1 / 20);
  private global = new RateLimiter(GUEST_BURST, GUESTS_PER_MINUTE / 60);

  /** Ce qui bloque la création, ou `null` si elle passe. */
  blockedBy(ip: string | undefined, now = Date.now()): 'adresse' | 'plafond' | null {
    // L'adresse d'abord : un appel qu'elle refuse ne prend rien aux autres.
    if (!this.perAddress.allow(addressKey(ip), now)) return 'adresse';
    return this.global.allow('tous', now) ? null : 'plafond';
  }
}
