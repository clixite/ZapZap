import type { RequestHandler } from 'express';
import { config } from './config';

/**
 * Les en-têtes de sécurité, posés à la main.
 *
 * Une demi-douzaine de lignes stables ne justifie pas une dépendance de plus.
 * Ce qui demande de l'attention n'est pas de les écrire mais de ne rien casser :
 * scripts/csp-check.mjs joue une partie dans un vrai navigateur et échoue à la
 * première violation. Le relancer après avoir touché à cette liste, ou ajouté
 * au client quoi que ce soit qui vienne d'ailleurs.
 */
const DIRECTIVES = [
  "default-src 'self'",
  // Ni script ni style en ligne : Vite n'en écrit pas, et React pose ses styles
  // par le DOM, que cette règle ne concerne pas. Rien à autoriser, donc.
  "script-src 'self'",
  "style-src 'self'",
  // `data:` pour les photos de profil, `blob:` pour celle qu'on est en train de
  // recadrer sur l'appareil avant de l'envoyer.
  "img-src 'self' data: blob:",
  "font-src 'self'",
  "media-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/**
 * La politique, avec l'adresse du temps réel écrite en toutes lettres.
 *
 * `connect-src 'self'` devrait couvrir la WebSocket du même hôte, et le fait
 * dans Chrome et Firefox. Safari ne l'a compris qu'après la version 15.3
 * (bugs.webkit.org/show_bug.cgi?id=201591) : sur un iPhone plus ancien, la
 * partie ne s'ouvrirait jamais. On nomme donc l'hôte — celui par lequel on nous
 * joint, qui est « self » par définition, et qui reste juste en local comme
 * derrière un autre domaine.
 */
export function contentSecurityPolicy(host: string | undefined): string {
  const realtime = host && /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? ` ws://${host} wss://${host}` : '';
  return `${DIRECTIVES}; connect-src 'self'${realtime};`;
}

/** Ce que le jeu n'utilise pas, et qu'aucun script n'a donc à demander. */
const PERMISSIONS = 'camera=(), display-capture=(), geolocation=(), microphone=(), midi=(), payment=(), usb=()';

export function securityHeaders({ hsts = config.isProduction } = {}): RequestHandler {
  return (req, res, next) => {
    res.setHeader('Content-Security-Policy', contentSecurityPolicy(req.headers.host));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Doublon de `frame-ancestors` pour les navigateurs qui ne le lisent pas.
    res.setHeader('X-Frame-Options', 'DENY');
    // Le lien de connexion porte son jeton dans l'adresse : elle ne sort pas.
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', PERMISSIONS);
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    // Pour cet hôte seulement : ni `includeSubDomains` ni `preload`, le domaine
    // parent porte d'autres services qui n'ont rien demandé.
    if (hsts) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  };
}
