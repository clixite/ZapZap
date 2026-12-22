import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { Config } from '../src/config';
import { createMailer } from '../src/mail/mailer';

/**
 * L'envoi par SMTP, contre un vrai serveur — minimal, mais sur une vraie prise.
 *
 * C'est le seul chemin qui traverse nodemailer, et rien ne l'exerçait : une
 * version majeure pouvait changer l'enveloppe ou l'encodage sans qu'aucun test
 * ne bronche. On lit donc ce qui arrive de l'autre côté du fil.
 */

interface Received {
  mailFrom: string;
  rcptTo: string[];
  auth: string;
  data: string;
}

let server: net.Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

function smtpServer(received: Received[], refuse = false): Promise<number> {
  server = net.createServer((socket) => {
    const mail: Received = { mailFrom: '', rcptTo: [], auth: '', data: '' };
    let buffer = '';
    let inData = false;
    socket.on('error', () => {});
    socket.write('220 essai ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const end = buffer.indexOf(inData ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          inData = false;
          mail.data = line;
          received.push(mail);
          socket.write('250 recu\r\n');
        } else if (/^EHLO/i.test(line)) socket.write('250-essai\r\n250 AUTH PLAIN\r\n');
        else if (/^AUTH PLAIN/i.test(line)) {
          mail.auth = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString('utf8');
          socket.write('235 ok\r\n');
        } else if (/^MAIL FROM/i.test(line)) {
          mail.mailFrom = /<(.*?)>/.exec(line)?.[1] ?? '';
          socket.write('250 ok\r\n');
        } else if (/^RCPT TO/i.test(line)) {
          mail.rcptTo.push(/<(.*?)>/.exec(line)?.[1] ?? '');
          socket.write(refuse ? '550 inconnu\r\n' : '250 ok\r\n');
        } else if (/^DATA/i.test(line)) {
          inData = true;
          socket.write('354 allez-y\r\n');
        } else if (/^QUIT/i.test(line)) socket.end('221 au revoir\r\n');
        else socket.write('250 ok\r\n');
      }
    });
  });
  return new Promise((resolve) => {
    server!.listen(0, '127.0.0.1', () => resolve((server!.address() as net.AddressInfo).port));
  });
}

function smtpConfig(port: number): Config {
  return {
    mailProvider: 'smtp',
    mailFrom: 'ZapZap <no-reply@exemple.be>',
    smtpHost: '127.0.0.1',
    smtpPort: port,
    smtpUser: 'facteur',
    smtpPass: 'mot-de-passe',
  } as unknown as Config;
}

describe('lien magique par SMTP', () => {
  it('livre au bon destinataire, avec l’expéditeur, le sujet et le lien intacts', async () => {
    const received: Received[] = [];
    const mailer = createMailer(smtpConfig(await smtpServer(received)));
    const url = 'https://exemple.be/verify?t=abc_DEF-123';
    await mailer.sendMagicLink('joueuse@exemple.be', url);

    expect(received).toHaveLength(1);
    const [mail] = received;
    expect(mail.mailFrom).toBe('no-reply@exemple.be');
    expect(mail.rcptTo).toEqual(['joueuse@exemple.be']);
    expect(mail.auth).toBe('\0facteur\0mot-de-passe');
    expect(mail.data).toMatch(/^From: ZapZap <no-reply@exemple\.be>\r$/m);
    expect(mail.data).toMatch(/^To: joueuse@exemple\.be\r$/m);
    // L'éclair du sujet n'est pas de l'ASCII : il doit voyager encodé.
    expect(mail.data).toMatch(/^Subject: =\?UTF-8\?/m);
    // « quoted-printable » coupe les lignes et code le signe égal.
    const plain = mail.data.replace(/=\r\n/g, '').replace(/=3D/g, '=');
    expect(plain.split(url).length - 1).toBe(2);
  });

  it('fait remonter un refus, pour que le lien ne compte pas dans le quota', async () => {
    const mailer = createMailer(smtpConfig(await smtpServer([], true)));
    await expect(mailer.sendMagicLink('inconnue@exemple.be', 'https://exemple.be/')).rejects.toThrow(/550/);
  });
});
