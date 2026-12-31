import type http from 'node:http';
import type { ServerHttp2Stream } from 'node:http2';
import type { Context } from '../context.ts';
import type { Logger } from '../logger.ts';

/**
 * Pede o fim do recebimento de um corpo recusado (B-12). No HTTP/1.x, a resposta leva `Connection: close`. No HTTP/2
 * (F-34), a conexão tem outros streams: depois de a resposta ser escrita, só este é encerrado, com
 * `RST_STREAM(NO_ERROR)` (RFC 9113 §8.1). Sem isso, um corpo lido pela metade mantém o stream aberto no servidor.
 */
export function stopReceiving(ctx: Context): void {
  const { req, res } = ctx;
  if (req.httpVersionMajor !== 2) {
    if (!res.headersSent) res.setHeader('Connection', 'close');
    return;
  }
  // O `finish` do `res` do modo compat só dispara quando o stream fecha: o fim da escrita é o do próprio stream.
  const { stream } = res as unknown as { stream: ServerHttp2Stream };
  stream.once('finish', () => stream.destroy());
}

/** Headers que só existem no HTTP/1.x: no HTTP/2, o Node lança no envio (RFC 9113 §8.2.2). */
const CONNECTION_HEADERS = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'http2-settings']);

const kFilter = Symbol('flowing.connectionHeaders');

type HeaderWriter = (this: http.ServerResponse, name: string, value: unknown) => unknown;

interface Filtered {
  [kFilter]?: { readonly setHeader: HeaderWriter; readonly appendHeader: HeaderWriter; readonly log: Logger };
}

function ignored(name: unknown, log: Logger): boolean {
  if (typeof name !== 'string' || !CONNECTION_HEADERS.has(name.trim().toLowerCase())) return false;
  log.debug({ header: name }, 'ignoring a connection header, not allowed in HTTP/2');
  return true;
}

// Compartilhadas por todas as respostas; o que é de cada uma fica em `[kFilter]`.
function setHeader(this: http.ServerResponse & Filtered, name: string, value: unknown): unknown {
  const original = this[kFilter]!;
  return ignored(name, original.log) ? this : original.setHeader.call(this, name, value);
}

function appendHeader(this: http.ServerResponse & Filtered, name: string, value: unknown): unknown {
  const original = this[kFilter]!;
  return ignored(name, original.log) ? this : original.appendHeader.call(this, name, value);
}

/**
 * Resposta HTTP/2 (F-34): headers de conexão definidos pela aplicação (comum ao repassar os de outro serviço) são
 * ignorados no `setHeader` e no `appendHeader`, e o mesmo handler vale nos dois protocolos. Não cobre os passados ao
 * `writeHead()`.
 */
export function ignoreConnectionHeaders(res: http.ServerResponse, log: Logger): void {
  const target = res as http.ServerResponse & Filtered;
  if (target[kFilter]) return;
  target[kFilter] = { setHeader: res.setHeader as HeaderWriter, appendHeader: res.appendHeader as HeaderWriter, log };
  res.setHeader = setHeader as http.ServerResponse['setHeader'];
  res.appendHeader = appendHeader as http.ServerResponse['appendHeader'];
}
