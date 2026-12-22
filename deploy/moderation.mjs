#!/usr/bin/env node
/**
 * Traiter les signalements des joueurs, et répondre à qui écrit au sujet de son
 * compte. En root sur le VPS :
 *
 *   docker exec zapzap node deploy/moderation.mjs signalements
 *   docker exec zapzap node deploy/moderation.mjs photo  <joueur>
 *   docker exec zapzap node deploy/moderation.mjs pseudo <joueur> <nouveau pseudo>
 *   docker exec zapzap node deploy/moderation.mjs classer <joueur>
 *   docker exec zapzap node deploy/moderation.mjs ecarter <joueur> [jours]
 *   docker exec zapzap node deploy/moderation.mjs reintegrer <joueur>
 *   docker exec zapzap node deploy/moderation.mjs prevenir <compte>      (ou --personne)
 *   docker exec zapzap node deploy/moderation.mjs compte <compte>
 *   docker exec zapzap node deploy/moderation.mjs supprimer <compte>     (puis --confirmer <identifiant>)
 *
 * Ce script ne touche pas à la base : il passe la commande au serveur en marche,
 * qui prévient les tables ouvertes. L'autre bout est server/src/admin.ts.
 */

import { connect } from 'node:net';
import { dirname, join } from 'node:path';

const door = connect(join(dirname(process.env.DB_PATH ?? './data/zapzap.db'), 'admin.sock'));
let answer = '';
door.setEncoding('utf8');
door.on('connect', () => door.write(`${JSON.stringify(process.argv.slice(2))}\n`));
door.on('data', (chunk) => (answer += chunk));
door.on('error', () => {});
door.on('close', () => {
  let reply;
  try {
    reply = JSON.parse(answer);
  } catch {
    reply = {
      ok: false,
      text: 'Le jeu ne répond pas : rien n’a été fait. Tourne-t-il, et dans ce conteneur ?\nSon journal dit « admin.unavailable » si cette commande n’a pas pu s’ouvrir au démarrage.',
    };
  }
  (reply.ok ? console.log : console.error)(reply.text);
  process.exitCode = reply.ok ? 0 : 1;
});
