/** Cliente HTTP da carga (F-56): `node:http`, para controlar conexões, pausas e envio em partes. */
import http from 'node:http';
import { buffer } from 'node:stream/consumers';
import { within } from './wait.ts';

export interface PendingRequest {
  /** Para enviar o corpo em partes: `write()` e `end()`. */
  req: http.ClientRequest;
  /** Os headers da resposta chegaram; o corpo fica parado até alguém ler. */
  response: Promise<http.IncomingMessage>;
}

export function open(port: number, options: http.RequestOptions): PendingRequest {
  const req = http.request({ host: '127.0.0.1', port, ...options });
  const response = new Promise<http.IncomingMessage>((resolve, reject) => {
    req.once('response', resolve);
    req.on('error', reject);
  });
  // Quem espera trata o erro; sem este `catch`, uma falha antes do `await` viraria unhandledRejection.
  response.catch(() => {});
  return { req, response };
}

export interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** Lê a resposta até o fim; uma resposta cortada no meio é erro. */
export async function read(response: Promise<http.IncomingMessage>): Promise<Reply> {
  const res = await within(response, 'the response headers');
  const body = await within(buffer(res), 'the response body');
  if (!res.complete) throw new Error(`incomplete response: ${body.length} bytes received`);
  return { status: res.statusCode!, headers: res.headers, body };
}

export function get(port: number, path: string, agent: http.Agent | false = false): Promise<Reply> {
  const { req, response } = open(port, { path, agent });
  req.end();
  return read(response);
}
