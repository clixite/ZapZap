import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/**
 * Deux instances sur une même machine, et une seule a de vrais joueurs.
 *
 * Les scripts de deploy/ tournent ici pour de bon, face à un faux `docker` qui
 * note ce qu'on lui demande. Seul `docker compose config`, qui ne fait que lire,
 * est le vrai : c'est lui qui dit quel volume serait monté.
 */

const REAL = '/usr/bin/docker';
const usable = process.platform === 'linux' && existsSync(REAL) && spawnSync(REAL, ['compose', 'version']).status === 0;

const FAKE_DOCKER = `#!/bin/bash
echo "docker $*" >> "$TRACE"
case "$1 $2" in
  compose\\ *) [[ "$*" != *" config"* ]] || exec ${REAL} "$@" ;;
  "container inspect")
    case "$3 $*" in
      zapzap\\ *Config.Env*) printf 'DB_PATH=/data/zapzap.db\\nJWT_SECRET=secret-des-joueurs\\n' ;;
      zapzap-preprod\\ *Config.Env*) printf 'DB_PATH=/data/zapzap.db\\nINSTANCE=preprod\\nJWT_SECRET=secret-d-essai\\n' ;;
      zapzap\\ *Mounts*) echo deploy_zapzap-data ;;
      zapzap-preprod\\ *Mounts*) echo zapzap-preprod-data ;;
      *RestartCount*) echo 0 ;;
      *State.Status*) echo exited ;;
      zapzap\\ *.Image*) cat "$TRACE.promue" 2>/dev/null || echo sha256:ancienne ;;
      zapzap-preprod\\ *.Image*) echo sha256:essayee ;;
    esac ;;
  "ps -a") [[ "$*" != *volume=emprunte* ]] || echo zapzap ;;
  "tag sha256:essayee") [[ "$3" != zapzap:latest ]] || echo sha256:essayee > "$TRACE.promue" ;;
  "run --rm")
    [[ "$*" != *REPORT* ]] || { printf base; printf 'REPORT %s 3 1\\n' "$(printf base | sha256sum | cut -d' ' -f1)" >&2; } ;;
esac
exit 0
`;

let app: string;
beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), 'zapzap-preprod-'));
  cpSync('deploy', join(app, 'deploy'), { recursive: true });
  writeFileSync(join(app, '.env'), 'JWT_SECRET=secret-des-joueurs\n');
  writeFileSync(join(app, '.env.preprod'), 'PREPROD_JWT_SECRET=secret-d-essai\nPREPROD_PASSWORD=porte\n');
  mkdirSync(join(app, 'bin'));
  const tool = (name: string, body: string) => {
    writeFileSync(join(app, 'bin', name), body);
    chmodSync(join(app, 'bin', name), 0o755);
  };
  tool('docker', FAKE_DOCKER);
  tool('git', '#!/bin/bash\necho abcdef1\n');
});
afterEach(() => rmSync(app, { recursive: true, force: true }));

/** Ce que Compose ferait, une fois tout résolu. */
function resolved(args: string[], env: Record<string, string> = {}) {
  const { status, stdout, stderr } = spawnSync(REAL, ['compose', ...args, 'config', '--format', 'json'], {
    cwd: app,
    env: { PATH: process.env.PATH, HOME: app, ...env },
    encoding: 'utf8',
  });
  return { status, stderr, config: status === 0 ? JSON.parse(stdout) : null };
}

/** Le déployeur, et ce qu'il a demandé à Docker. */
function deployer(env: Record<string, string>) {
  const trace = join(app, 'trace');
  const { status, stdout, stderr } = spawnSync('bash', ['deploy/deployer.sh'], {
    cwd: app,
    env: { PATH: `${join(app, 'bin')}:${process.env.PATH}`, HOME: app, TRACE: trace, BACKUP_DIR: join(app, 'copies'), ...env },
    encoding: 'utf8',
  });
  const asked = readFileSync(trace, 'utf8').split('\n');
  return { status, output: stdout + stderr, asked, changes: asked.filter((line) => /^docker (tag|stop|start|rmi)|compose .* (up|build)/.test(line)) };
}

const PRODUCTION = ['-p', 'deploy', '-f', 'deploy/docker-compose.yml', '-f', 'deploy/docker-compose.traefik.yml', '--env-file', '.env'];
const PREPROD = ['-f', 'deploy/docker-compose.preprod.yml', '-f', 'deploy/docker-compose.preprod.traefik.yml', '--env-file', '.env.preprod'];

describe.skipIf(!usable)('deux instances côte à côte', () => {
  it('la production garde ses noms, et ignore tout de la préproduction', () => {
    // Même si quelqu'un écrivait ces réglages dans son .env.
    writeFileSync(join(app, '.env'), 'JWT_SECRET=s\nINSTANCE=preprod\nACCESS_PASSWORD=porte\n');
    const { config } = resolved(PRODUCTION);
    expect(Object.keys(config.services)).toEqual(['zapzap']);
    const { environment, ...service } = config.services.zapzap;
    expect(service).toMatchObject({ container_name: 'zapzap', image: 'zapzap:latest', mem_limit: '2147483648' });
    expect(service.ports).toMatchObject([{ host_ip: '127.0.0.1', published: '3210', target: 3000 }]);
    expect(config.volumes).toEqual({ 'zapzap-data': { name: 'deploy_zapzap-data' } });
    expect(environment.PUBLIC_URL).toBe('https://zapzap.clixite-prod.cloud');
    expect(environment).not.toHaveProperty('INSTANCE');
    expect(environment).not.toHaveProperty('ACCESS_PASSWORD');
  });

  it('la préproduction n’a rien en commun avec elle, et des limites plus basses', () => {
    const { config } = resolved(PREPROD, { JWT_SECRET: 'remplace' });
    expect(config.name).toBe('zapzap-preprod');
    // Le nom du service est aussi un nom sur le réseau du proxy : le même
    // enverrait un joueur sur deux en préproduction.
    expect(Object.keys(config.services)).toEqual(['preprod']);
    const { environment, ...service } = config.services.preprod;
    expect(service).toMatchObject({ container_name: 'zapzap-preprod', image: 'zapzap-preprod:latest' });
    expect(service).toMatchObject({ cpus: 0.5, mem_limit: '536870912', memswap_limit: '536870912', oom_score_adj: 500 });
    expect(service.ports).toHaveLength(1);
    expect(service.ports).toMatchObject([{ host_ip: '127.0.0.1', published: '3211' }]);
    expect(config.volumes).toEqual({ 'preprod-data': { name: 'zapzap-preprod-data' } });
    expect(environment).toMatchObject({ INSTANCE: 'preprod', ACCESS_PASSWORD: 'porte', JWT_SECRET: 'secret-d-essai' });
  });

  it('le routeur porte les noms de l’instance, et rien que Traefik prendrait pour un gabarit', () => {
    const router = (instance: string) =>
      spawnSync(
        'bash',
        ['-c', 'source deploy/instance.sh; APP_DIR=.; eval "$(sed -n "/^router_file()/,/^}/p" deploy/install.sh)"; router_file'],
        { cwd: app, env: { PATH: process.env.PATH, INSTANCE: instance }, encoding: 'utf8' },
      ).stdout;
    expect(router('')).toBe(readFileSync('deploy/traefik-zapzap.yml', 'utf8'));
    expect(router('preprod')).toContain('Host(`zapzap-preprod.clixite-prod.cloud`)');
    expect(router('preprod')).toContain('- url: http://zapzap-preprod:3000');
    expect(router('preprod')).not.toMatch(/^ {4}zapzap:|service: zapzap$/m);
    // Une seule erreur, même en commentaire, et Traefik ignore tout son dossier.
    for (const instance of ['', 'preprod']) expect(router(instance)).not.toContain('{{');
  });

  it('une commande tapée à la main ne les mélange pas', () => {
    // Le bon fichier sous le projet de production : ni leur volume, ni leur service.
    const { config } = resolved(['-p', 'deploy', ...PREPROD], { JWT_SECRET: 'remplace' });
    expect(Object.keys(config.services)).toEqual(['preprod']);
    expect(JSON.stringify(config)).not.toContain('zapzap-data"');
    // Le fichier de production avec les réglages de préproduction : refusé.
    const mixed = resolved(['-p', 'deploy', '-f', 'deploy/docker-compose.yml', '--env-file', '.env.preprod']);
    expect(mixed.status).not.toBe(0);
    expect(mixed.stderr).toContain('JWT_SECRET est obligatoire');
  });

  it('le déployeur met à jour la préproduction sans toucher à la production', () => {
    const { status, output, changes } = deployer({ ACTION: 'preprod' });
    expect([status, output]).toEqual([0, expect.stringContaining('En service')]);
    expect(changes.filter((line) => line.includes('compose'))).toHaveLength(2);
    for (const line of changes) expect(line).toMatch(/-p zapzap-preprod |zapzap-preprod:avant-/);
    expect(existsSync(join(app, 'copies'))).toBe(true);
  });

  it('une base sans compte n’arrête que la production', () => {
    // La préproduction est vide après chaque contrôle ; la production ne l'est jamais.
    const empty = readFileSync(join(app, 'bin', 'docker'), 'utf8').replace('REPORT %s 3 1', 'REPORT %s 0 0');
    writeFileSync(join(app, 'bin', 'docker'), empty);
    expect(deployer({ ACTION: 'preprod' }).status).toBe(0);
    const { status, output } = deployer({ ACTION: 'promouvoir' });
    expect(output).toContain('Pas de sauvegarde, pas de mise à jour');
    expect(status).toBe(1);
  });

  it.each([
    ['le volume de production', { PREPROD_VOLUME: 'deploy_zapzap-data' }, 'est un volume de production'],
    ['ce volume sous un autre projet', { PREPROD_VOLUME: 'autre_zapzap-data' }, 'est un volume de production'],
    ['un volume monté par un autre conteneur', { PREPROD_VOLUME: 'emprunte' }, 'est déjà monté par : zapzap'],
    ['le secret de production', { PREPROD_JWT_SECRET: 'secret-des-joueurs' }, 'le même secret'],
    ['le conteneur de production', { CONTAINER_NAME: 'zapzap' }, 'n\'est pas à cette instance (preprod)'],
  ])('la préproduction refuse %s, avant de rien modifier', (_nom, mistake, reason) => {
    for (const ACTION of ['preprod', 'preprod-retour', 'preprod-restaurer']) {
      const { status, output, changes } = deployer({ ACTION, ...mistake });
      expect(output).toContain(reason);
      expect(status).toBe(1);
      expect(changes).toEqual([]);
    }
  });

  it('et la production refuse le conteneur de la préproduction', () => {
    const { status, output, changes } = deployer({ CONTAINER_NAME: 'zapzap-preprod' });
    expect(output).toContain('n\'est pas à cette instance (production)');
    expect(status).toBe(1);
    expect(changes).toEqual([]);
  });

  it('la promotion sert l’image essayée, sans rien construire', () => {
    const { status, asked, changes } = deployer({ ACTION: 'promouvoir' });
    expect(status).toBe(0);
    expect(asked.filter((line) => / build/.test(line))).toEqual([]);
    // L'ancienne est gardée avant que la nouvelle ne prenne sa place.
    expect(changes).toEqual([
      expect.stringMatching(/^docker tag sha256:ancienne zapzap:avant-/),
      'docker tag sha256:essayee zapzap:latest',
      expect.stringMatching(/compose -p deploy .* up -d --no-build$/),
    ]);
    expect(deployer({ ACTION: 'preprod-promouvoir' }).output).toContain('que vers la production');
  });
});
