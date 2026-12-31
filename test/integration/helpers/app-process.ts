/** Sobe um app de `test/integration/apps` como processo filho, para receber sinais de verdade (F-56). */
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { until, within } from './wait.ts';

/** Mensagem que o app manda pelo canal IPC. */
export interface AppMessage {
  type: string;
  [key: string]: unknown;
}

export interface AppProcess {
  readonly port: number;
  /** Mensagens de um tipo recebidas até agora. */
  messages(type: string): AppMessage[];
  /** Espera até `count` mensagens do tipo. */
  waitFor(type: string, count?: number): Promise<void>;
  send(message: string): void;
  signal(signal: NodeJS.Signals): void;
  /** Espera o processo terminar sozinho. */
  exit(): Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Mata o processo, se ainda estiver vivo. Para o `after`/`finally` do teste. */
  stop(): Promise<void>;
}

const root = fileURLToPath(new URL('../../../', import.meta.url));

export async function startApp(name: string, config: object): Promise<AppProcess> {
  const script = fileURLToPath(new URL(`../apps/${name}.ts`, import.meta.url));
  const env: NodeJS.ProcessEnv = { ...process.env, FLOWING_IT_CONFIG: JSON.stringify(config) };
  delete env['NODE_TEST_CONTEXT'];
  const child = spawn(process.execPath, ['--import', 'tsx', script], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });

  let output = '';
  const collect = (chunk: Buffer) => {
    output += chunk.toString();
  };
  child.stdout?.on('data', collect);
  child.stderr?.on('data', collect);

  const received: AppMessage[] = [];
  child.on('message', (message) => received.push(message as AppMessage));

  // `close`, e não `exit`: só dispara depois que o IPC e as saídas foram lidos até o fim.
  let ended = false;
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => {
      ended = true;
      resolve({ code, signal });
    });
  });

  const messages = (type: string) => received.filter((m) => m.type === type);
  const waitFor = async (type: string, count = 1): Promise<void> => {
    try {
      await until(() => {
        if (messages(type).length >= count) return true;
        if (ended) throw new Error('the app process ended');
        return false;
      }, `${count} "${type}" message(s)`);
    } catch (err) {
      throw new Error(`${(err as Error).message}; got ${messages(type).length}. Output:\n${output}`, { cause: err });
    }
  };
  const stop = async (): Promise<void> => {
    if (!ended) child.kill('SIGKILL');
    await closed;
  };

  try {
    await waitFor('listening');
  } catch (err) {
    await stop();
    throw err;
  }

  return {
    port: messages('listening')[0]!['port'] as number,
    messages,
    waitFor,
    send: (message) => {
      child.send(message);
    },
    signal: (signal) => {
      child.kill(signal);
    },
    exit: () => within(closed, 'the app process to exit', 30_000),
    stop,
  };
}
