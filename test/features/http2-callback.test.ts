/**
 * F-34, entrega A: `app.callback()` num servidor `http2` próprio. Recusas com o body lido pela metade, headers de
 * conexão definidos pela aplicação, `UnsupportedWarning` e `ctx.ip`/`ctx.protocol` no `onResponse`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { type Context, createApp, Get, type Logger, multipart, Post, Router, urlencoded } from 'flowingts';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/tls/${name}`, import.meta.url));

const warnings: Error[] = [];
process.on('warning', (w) => warnings.push(w));

const lines: { level: string; msg: string; data: Record<string, unknown> }[] = [];
const logger: Logger = (() => {
  const write = (level: string) => (obj: object | string, msg?: string) => {
    lines.push({ level, msg: typeof obj === 'string' ? obj : (msg ?? ''), data: typeof obj === 'string' ? {} : { ...obj } });
  };
  const self: Logger = { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error'), child: () => self };
  return self;
})();

/** O que o `onResponse` viu em cada requisição. */
const observed: { path: string; ip: string; protocol: string; status: number }[] = [];
let lateBytes: PromiseWithResolvers<number>;

const FORBIDDEN = {
  Connection: 'keep-alive',
  'Keep-Alive': 'timeout=5',
  'Proxy-Connection': 'keep-alive',
  'Transfer-Encoding': 'chunked',
  Upgrade: 'websocket',
  'HTTP2-Settings': 'AAMAAABkAAQAAP__',
};

@Router('/')
class Routes {
  @Get('/ping') ping() {
    return { ok: true };
  }
  @Post('/echo') echo(ctx: Context) {
    return { body: ctx.body };
  }
  @Post('/upload', { files: { arq: { maxSize: '1kb' } } }) upload() {
    return { ok: true };
  }
  @Post('/ignora') ignora() {
    return { ok: true };
  }
  @Post('/tarde') tarde(ctx: Context) {
    let size = 0;
    ctx.req.on('data', (chunk: Buffer) => {
      size += chunk.length;
    });
    ctx.req.on('end', () => lateBytes.resolve(size));
    ctx.status(202).json({ accepted: true });
  }
  @Get('/set') set(ctx: Context) {
    for (const [name, value] of Object.entries(FORBIDDEN)) ctx.res.setHeader(name, value);
    ctx.header('Keep-Alive', 'timeout=5');
    ctx.res.setHeader('X-Kept', 'yes');
    return { ok: true };
  }
  @Get('/append') append(ctx: Context) {
    for (const [name, value] of Object.entries(FORBIDDEN)) ctx.res.appendHeader(name, value);
    ctx.res.appendHeader('X-Kept', 'yes');
    return { ok: true };
  }
  @Get('/write-head') writeHead(ctx: Context) {
    ctx.res.writeHead(200, { 'keep-alive': 'timeout=5' });
    ctx.res.end('never');
  }
  @Get('/write-head-async') async writeHeadAsync(ctx: Context) {
    await new Promise((resolve) => setImmediate(resolve));
    ctx.res.writeHead(200, { upgrade: 'websocket' });
    ctx.res.end('never');
  }
}

const app = createApp({
  logger,
  shutdown: false,
  bodyLimit: 1024,
  parsers: { 'application/x-www-form-urlencoded': urlencoded(), 'multipart/form-data': multipart() },
})
  .beforeBody({ middlewares: [(ctx, next) => (ctx.req.headers['x-refuse'] ? ctx.throw(401, 'No', 'UNAUTHORIZED') : next())] })
  .onResponse((ctx, info) => {
    observed.push({ path: ctx.path, ip: ctx.ip, protocol: ctx.protocol, status: info.status });
  })
  .mount(Routes);

const listener = app.callback();
const h2 = http2.createSecureServer(
  { key: fixture('default.key'), cert: fixture('default.crt') },
  listener as unknown as (req: http2.Http2ServerRequest, res: http2.Http2ServerResponse) => void,
);
const h1 = http.createServer(listener);

/** Um item por stream aberto no servidor: resolve quando ele fecha. */
const serverStreams: Promise<void>[] = [];
h2.on('stream', (stream) => {
  serverStreams.push(new Promise((resolve) => stream.once('close', () => resolve())));
});

let client: http2.ClientHttp2Session;
let origin: string;

before(async () => {
  await new Promise<void>((resolve) => h2.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => h1.listen(0, '127.0.0.1', resolve));
  origin = `https://127.0.0.1:${(h2.address() as AddressInfo).port}`;
});

after(async () => {
  h1.closeAllConnections();
  await new Promise((resolve) => h1.close(resolve));
  await new Promise((resolve) => h2.close(resolve));
});

/** Sessão nova por suíte, fechada no fim dela. */
function useSession() {
  before(() => {
    client = http2.connect(origin, { rejectUnauthorized: false });
  });
  after(() => new Promise<void>((resolve) => client.close(resolve)));
  beforeEach(() => {
    observed.length = 0;
    serverStreams.length = 0;
  });
}

interface Reply {
  status: number;
  headers: http2.IncomingHttpHeaders;
  body: string;
  rstCode: number | undefined;
}

/** Com `open`, o corpo fica incompleto: o cliente escreve e não encerra. Resolve quando o stream fecha. */
function send(headers: http2.OutgoingHttpHeaders, body?: string | Buffer, open = false): Promise<Reply> {
  return new Promise((resolve) => {
    const stream = client.request(headers, { endStream: body === undefined && !open });
    const reply: Reply = { status: 0, headers: {}, body: '', rstCode: undefined };
    stream.setEncoding('utf8');
    stream.on('response', (h) => {
      reply.status = h[':status'] ?? 0;
      reply.headers = h;
    });
    stream.on('data', (chunk) => {
      reply.body += chunk;
    });
    stream.on('error', () => {});
    const done = () => {
      reply.rstCode = stream.rstCode;
      resolve(reply);
    };
    stream.on('close', done);
    // Node 22: com bytes presos pelo controle de fluxo, o cliente recebe o RST (`closed`) mas nem sempre emite `close`.
    // Sem o RST do servidor, `closed` continua false e o teste estoura o prazo.
    stream.on('end', () => {
      const poll = () => {
        if (!stream.closed) return void setTimeout(poll, 5).unref();
        done();
        stream.destroy();
      };
      poll();
    });
    if (body !== undefined) {
      if (open) stream.write(body);
      else stream.end(body);
    }
  });
}

const post = (path: string, type: string, extra: http2.OutgoingHttpHeaders = {}) => ({
  ':method': 'POST',
  ':path': path,
  'content-type': type,
  ...extra,
});

/** Espera o servidor fechar todos os streams e o `onResponse` de cada um. */
async function settled(count: number) {
  await Promise.all(serverStreams);
  while (observed.length < count) await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function sessionAlive() {
  const next = await send({ ':path': '/ping' });
  assert.equal(next.status, 200);
  assert.equal(client.destroyed, false);
}

const MULTIPART = 'multipart/form-data; boundary=x';
const part = (disposition: string, size: number) => `--x\r\ncontent-disposition: form-data; ${disposition}\r\n\r\n${'a'.repeat(size)}`;
const complete = (body: string) => `${body}\r\n--x--\r\n`;

describe('F-34 · HTTP/2: 413 com o body lido em parte', () => {
  useSession();

  const big = 'a'.repeat(64 * 1024);
  const cases = [
    { name: 'JSON', path: '/echo', type: 'application/json', body: `"${big}"`, code: 'PAYLOAD_TOO_LARGE' },
    {
      name: 'urlencoded()',
      path: '/echo',
      type: 'application/x-www-form-urlencoded',
      body: `a=${big}`,
      code: 'PAYLOAD_TOO_LARGE',
    },
    { name: 'multipart()', path: '/echo', type: MULTIPART, body: complete(part('name="a"', 64 * 1024)), code: 'PAYLOAD_TOO_LARGE' },
    {
      name: 'upload',
      path: '/upload',
      type: MULTIPART,
      body: complete(part('name="arq"; filename="a.txt"', 64 * 1024)),
      code: 'FILE_TOO_LARGE',
    },
  ];

  for (const c of cases) {
    for (const open of [true, false]) {
      it(`${c.name}, body ${open ? 'incompleto' : 'completo'}`, async () => {
        // Sem Content-Length: o limite só é descoberto na leitura.
        const reply = await send(post(c.path, c.type), c.body, open);
        assert.equal(reply.status, 413);
        assert.equal(JSON.parse(reply.body).code, c.code);
        assert.equal(reply.headers.connection, undefined);
        await settled(1);
        assert.equal(observed.length, 1);
        assert.equal(observed[0]!.status, 413);
        await sessionAlive();
      });
    }
  }

  it('upload com mais de 1 MiB a descartar responde sem esperar o resto', async () => {
    const body = part('name="arq"; filename="a.txt"', 2 * 1024 * 1024);
    const reply = await send(post('/upload', MULTIPART), body, true);
    assert.equal(reply.status, 413);
    assert.equal(JSON.parse(reply.body).code, 'FILE_TOO_LARGE');
    await settled(1);
    assert.equal(observed.length, 1);
    await sessionAlive();
  });

  it('pelo Content-Length, o stream também fecha', async () => {
    const reply = await send(post('/echo', 'application/json', { 'content-length': '4096' }), '"a', true);
    assert.equal(reply.status, 413);
    await settled(1);
    await sessionAlive();
  });
});

describe('F-34 · HTTP/2: corpo que o framework não lê', () => {
  useSession();

  const cases = [
    { name: 'recusa no beforeBody', path: '/echo', headers: { 'x-refuse': '1' }, status: 401 },
    { name: '404', path: '/nada', headers: {}, status: 404 },
    { name: 'handler que não lê o body', path: '/ignora', headers: {}, status: 200 },
  ];

  for (const c of cases) {
    it(`${c.name}: o stream fecha`, async () => {
      const reply = await send(post(c.path, 'application/octet-stream', c.headers), 'a'.repeat(128 * 1024), true);
      assert.equal(reply.status, c.status);
      await settled(1);
      assert.equal(observed.length, 1);
      await sessionAlive();
    });
  }

  it('um handler que responde antes de terminar de ler o ctx.req não é cortado', async () => {
    lateBytes = Promise.withResolvers<number>();
    const stream = client.request(post('/tarde', 'application/octet-stream'), { endStream: false });
    const responded = new Promise<number>((resolve) => stream.on('response', (h) => resolve(h[':status'] ?? 0)));
    stream.write('a'.repeat(1000));
    assert.equal(await responded, 202);
    stream.resume();
    await new Promise((resolve) => setTimeout(resolve, 50));
    stream.end('b'.repeat(200 * 1024));
    assert.equal(await lateBytes.promise, 1000 + 200 * 1024);
    await settled(1);
    await sessionAlive();
  });
});

describe('F-34 · HTTP/2: headers de conexão definidos pela aplicação', () => {
  useSession();

  for (const path of ['/set', '/append']) {
    it(`${path}: são ignorados, com log debug, e o resto é enviado`, async () => {
      lines.length = 0;
      const reply = await send({ ':path': path });
      assert.equal(reply.status, 200);
      assert.deepEqual(JSON.parse(reply.body), { ok: true });
      assert.equal(reply.headers['x-kept'], 'yes');
      for (const name of Object.keys(FORBIDDEN)) assert.equal(reply.headers[name.toLowerCase()], undefined, name);
      const logged = new Set(lines.filter((l) => l.level === 'debug').map((l) => l.data.header));
      for (const name of Object.keys(FORBIDDEN)) assert.ok(logged.has(name), name);
    });
  }

  for (const path of ['/write-head', '/write-head-async']) {
    it(`${path}: o header proibido encerra só aquele stream`, async () => {
      const escaped: unknown[] = [];
      const capture = (err: unknown) => escaped.push(err);
      process.on('uncaughtExceptionMonitor', capture);
      process.on('unhandledRejection', capture);
      try {
        const reply = await send({ ':path': path });
        assert.equal(reply.status, 0);
        await settled(1);
        assert.equal(observed.length, 1);
        await sessionAlive();
        assert.deepEqual(escaped, []);
      } finally {
        process.off('uncaughtExceptionMonitor', capture);
        process.off('unhandledRejection', capture);
      }
    });
  }
});

describe('F-34 · HTTP/2: conexão no onResponse', () => {
  useSession();

  it('ctx.ip e ctx.protocol têm os valores da conexão, também num stream encerrado pelo framework', async () => {
    await send({ ':path': '/ping' });
    await send(post('/echo', 'application/json'), `"${'a'.repeat(64 * 1024)}"`, true);
    await settled(2);
    assert.deepEqual(
      observed.map((o) => [o.ip, o.protocol]),
      [
        ['127.0.0.1', 'https'],
        ['127.0.0.1', 'https'],
      ],
    );
  });
});

describe('F-34 · o mesmo listener em HTTP/1.1', () => {
  /** Corpo sem `Content-Length` (chunked) e sem fim. */
  const request = (path: string, headers: http.OutgoingHttpHeaders, body: string) =>
    new Promise<{ status: number; connection: string | undefined }>((resolve, reject) => {
      const { port } = h1.address() as AddressInfo;
      const req = http.request({ port, host: '127.0.0.1', path, method: 'POST', headers }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, connection: res.headers.connection }));
      });
      req.on('error', reject);
      req.write(body);
    });

  it('413 e recusa no beforeBody continuam com `Connection: close`', async () => {
    const tooLarge = await request('/echo', { 'content-type': 'application/json' }, `"${'a'.repeat(4096)}`);
    assert.deepEqual([tooLarge.status, tooLarge.connection], [413, 'close']);
    const refused = await request('/echo', { 'content-type': 'application/json', 'x-refuse': '1' }, '"a');
    assert.deepEqual([refused.status, refused.connection], [401, 'close']);
  });
});

describe('F-34 · avisos do Node', () => {
  it('nenhum UnsupportedWarning foi emitido nos caminhos acima', () => {
    assert.deepEqual(
      warnings.filter((w) => w.name === 'UnsupportedWarning').map((w) => w.message),
      [],
    );
  });
});
