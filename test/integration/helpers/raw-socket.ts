/** Sockets crus (F-56): conexão keep-alive ociosa e conexão nova recusada. */
import { connect, type Socket } from 'node:net';
import { within } from './wait.ts';

export interface IdleConnection {
  socket: Socket;
  /** Resolve quando a conexão termina. */
  closed: Promise<void>;
}

/** Faz uma requisição, lê a resposta inteira (com `Content-Length`) e deixa a conexão aberta. */
export async function openIdleConnection(port: number, path: string): Promise<IdleConnection> {
  const socket = connect(port, '127.0.0.1');
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  const answered = new Promise<void>((resolve, reject) => {
    let text = '';
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      text += chunk.toString('latin1');
      const head = text.indexOf('\r\n\r\n');
      const length = /content-length: (\d+)/i.exec(text);
      if (head !== -1 && length && text.length >= head + 4 + Number(length[1])) resolve();
    });
  });
  socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
  await within(answered, 'the response on the keep-alive connection');
  return { socket, closed };
}

/** Se uma conexão nova é recusada. A sonda é derrubada na hora, para não segurar o `close()` do servidor. */
export function isRefused(port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'ECONNREFUSED') resolve(true);
      // Aceita pelo kernel e derrubada pelo fechamento do servidor: tente de novo.
      else if (err.code === 'ECONNRESET') resolve(false);
      else reject(err);
    });
  });
}
