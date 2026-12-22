import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Le vrai serveur, dans son propre processus.
 *
 * Pour ce qu'un test en mémoire ne peut pas dire : le démarrage, l'arrêt, une
 * mort brutale, une base relue par un autre processus.
 */

const running = new Set<ChildProcess>();

export interface ServerProcess {
  url: string;
  child: ChildProcess;
  output: () => string;
  /** Envoie le signal et rend le code de sortie. */
  stop: (signal: NodeJS.Signals) => Promise<number | null>;
}

export async function startServer(env: Record<string, string>): Promise<ServerProcess> {
  const child = spawn(process.execPath, ['--import', 'tsx', 'server/src/index.ts'], {
    env: { ...process.env, PORT: '0', JWT_SECRET: 'secret-de-test', MAIL_PROVIDER: 'none', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => {
      running.delete(child);
      resolve(code);
    }),
  );
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));

  // Le port, c'est lui qui le dit. En réserver un d'avance laissait à un test voisin
  // le temps de le prendre : on parlait alors à son serveur en croyant parler au nôtre.
  const announced = () => /"event":"server\.started","port":(\d+)/.exec(output)?.[1];
  for (let i = 0; !announced(); i++) {
    if (i > 600 || child.exitCode !== null) throw new Error(`le serveur ne démarre pas :\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const url = `http://127.0.0.1:${announced()}`;
  await fetch(`${url}/api/health`);
  return {
    url,
    child,
    output: () => output,
    stop: (signal) => {
      child.kill(signal);
      return exited;
    },
  };
}

/** À appeler après chaque test : un échec en chemin ne doit pas laisser un serveur derrière lui. */
export function killServers(): void {
  for (const child of running) child.kill('SIGKILL');
}
