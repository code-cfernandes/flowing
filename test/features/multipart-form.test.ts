import assert from 'node:assert/strict';
import { Agent, request } from 'node:http';
import { after, before, describe, it } from 'node:test';
import {
  type AppOptions,
  type Context,
  contracts,
  createApp,
  csrf,
  Get,
  multipart,
  Post,
  Router,
  type RouteSchemas,
  Type,
  urlencoded,
} from 'flowingts';
import { z } from 'zod';
import { startServer, type TestServer } from '../helpers/server.ts';

const MULTIPART = 'multipart/form-data';
const BOUNDARY = 'xx-flowing';
const TYPE = `${MULTIPART}; boundary=${BOUNDARY}`;

const field = (name: string, value: string) => `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
const filePart = (name: string, filename: string, content: string) =>
  `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n${content}\r\n`;
const END = `--${BOUNDARY}--\r\n`;
const form = (...parts: string[]) => parts.join('') + END;
const fields = (entries: [string, string][]) => form(...entries.map(([k, v]) => field(k, v)));

const typed = {
  body: Type.Object(
    { n: Type.Integer(), ok: Type.Boolean(), tags: Type.Array(Type.String()), pagina: Type.Integer({ default: 1 }) },
    { additionalProperties: false },
  ),
} satisfies RouteSchemas;

@Router('/')
class Routes {
  @Post('/raw') raw(ctx: Context) {
    return { body: ctx.body ?? null, files: ctx.files('x' as never).length, unread: !ctx.req.readableDidRead };
  }
  @Get('/raw') get(ctx: Context) {
    return { body: ctx.body ?? null, unread: !ctx.req.readableDidRead };
  }
  @Post('/shape') shape(ctx: Context) {
    const body = ctx.body as Record<string, unknown>;
    return { body, proto: Object.getPrototypeOf(body) === null };
  }
  @Post('/typed', typed) typed(ctx: Context<typeof typed>) {
    return ctx.body;
  }
  @Post('/upload', { files: { doc: {} } }) upload(ctx: Context) {
    return { body: ctx.body, size: ctx.file('doc' as never) === undefined ? 0 : (ctx.file('doc' as never) as { size: number }).size };
  }
  @Post('/only-form', { files: {} }) onlyForm(ctx: Context) {
    return { size: (ctx.body as { a: string }).a.length };
  }
}

const app = (options: AppOptions = {}) =>
  createApp({ logger: false, shutdown: false, parsers: { [MULTIPART]: multipart() }, ...options }).mount(Routes);

interface Reply {
  status: number;
  body: any;
  reused: boolean;
}

/** Requisição de verdade, com `Content-Length` ou em chunks. */
function send(
  server: TestServer,
  path: string,
  body: string,
  { chunked = false, type = TYPE, method = 'POST', headers = {} as Record<string, string>, agent }: SendOptions = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(
      `${server.url}${path}`,
      {
        method,
        ...(agent ? { agent } : {}),
        headers: {
          'content-type': type,
          ...(chunked ? { 'transfer-encoding': 'chunked' } : { 'content-length': String(Buffer.byteLength(body)) }),
          ...headers,
        },
      },
      (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => {
          text += c;
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null, reused: req.reusedSocket }));
      },
    );
    req.on('error', reject);
    if (chunked && body) {
      const half = Math.ceil(body.length / 2);
      req.write(body.slice(0, half));
      req.end(body.slice(half));
    } else req.end(body);
  });
}

interface SendOptions {
  chunked?: boolean;
  type?: string;
  method?: string;
  headers?: Record<string, string>;
  agent?: Agent;
}

async function withServer(a: Parameters<typeof startServer>[0], run: (server: TestServer) => Promise<void>): Promise<void> {
  const server = await startServer(a);
  try {
    await run(server);
  } finally {
    await server.close();
  }
}

for (const chunked of [false, true]) {
  describe(`F-57 · multipart(): comportamento (${chunked ? 'chunked' : 'Content-Length'})`, () => {
    let server: TestServer;
    before(async () => {
      server = await startServer(app({ bodyLimit: 2048, uploads: { limits: { fields: 4, parts: 6, fieldSize: 100 } } }));
    });
    after(() => server.close());

    const post = (path: string, body: string, options: SendOptions = {}) => send(server, path, body, { chunked, ...options });
    const code = async (body: string, path = '/raw', options: SendOptions = {}) => {
      const r = await post(path, body, options);
      return [r.status, r.body.code];
    };

    it('só campos: ctx.body preenchido, ctx.files() vazio', async () => {
      const r = await post('/raw', fields([['nome', 'Ana Maria']]));
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { body: { nome: 'Ana Maria' }, files: 0, unread: false });
    });

    it('TypeBox valida com coerção, e campo repetido vira array na ordem de chegada', async () => {
      const r = await post(
        '/typed',
        fields([
          ['n', '30'],
          ['ok', 'true'],
          ['tags', 'b'],
          ['tags', 'a'],
        ]),
      );
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { n: 30, ok: true, tags: ['b', 'a'], pagina: 1 });
      assert.deepEqual(
        await code(
          fields([
            ['n', 'x'],
            ['ok', 'true'],
          ]),
          '/typed',
        ),
        [400, 'VALIDATION_ERROR'],
      );
    });

    it('__proto__, constructor e prototype são descartadas; o objeto não tem protótipo; toString é chave comum', async () => {
      const r = await post(
        '/shape',
        fields([
          ['__proto__', '1'],
          ['constructor', '2'],
          ['prototype', '3'],
          ['toString', 'x'],
        ]),
      );
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { body: { toString: 'x' }, proto: true });
    });

    it('formulário sem campos vira {}', async () => {
      const r = await post('/raw', END);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.body, {});
    });

    it('GET e HEAD, outros tipos de mídia e 404: o corpo não é lido', async () => {
      const body = fields([['a', '1']]);
      assert.deepEqual((await post('/raw', body, { method: 'GET' })).body, { body: null, unread: true });
      assert.equal((await post('/raw', body, { method: 'HEAD' })).status, 200);
      assert.deepEqual((await post('/raw', body, { type: 'text/plain' })).body, { body: null, files: 0, unread: true });
      assert.equal((await post('/nada', body)).status, 404);
    });

    it('parte de arquivo, inclusive o input vazio do navegador: 400 UNEXPECTED_FILE', async () => {
      for (const part of [filePart('doc', 'a.txt', 'abc'), filePart('doc', '', '')]) {
        assert.deepEqual(await code(form(field('a', '1'), part)), [400, 'UNEXPECTED_FILE']);
      }
    });

    it('corpo acima do bodyLimit: 413 PAYLOAD_TOO_LARGE, mesmo sendo um arquivo', async () => {
      const big = fields(Array.from({ length: 4 }, (_, i) => [`c${i}`, 'x'.repeat(90)] as [string, string]));
      const a = await post('/raw', big + 'e'.repeat(3000));
      assert.equal(a.status, 413);
      assert.equal(a.body.code, 'PAYLOAD_TOO_LARGE');
      // Só com Content-Length o teto é conferido antes de olhar as partes.
      const b = await post('/raw', form(filePart('doc', 'a.bin', 'x'.repeat(4000))));
      assert.equal(b.status, chunked ? 400 : 413);
      assert.equal(b.body.code, chunked ? 'UNEXPECTED_FILE' : 'PAYLOAD_TOO_LARGE');
    });

    it('limites de campos, partes e tamanho de campo: 413 com o código de cada um', async () => {
      const many = (n: number) => fields(Array.from({ length: n }, (_, i) => [`c${i}`, 'x'] as [string, string]));
      assert.equal((await post('/raw', many(4))).status, 200);
      assert.deepEqual(await code(many(5)), [413, 'TOO_MANY_FIELDS']);
      assert.deepEqual(await code(fields([['a', 'x'.repeat(101)]])), [413, 'FIELD_TOO_LARGE']);
    });

    it('boundary ausente, corpo truncado, malformado ou de zero bytes: 400 INVALID_MULTIPART', async () => {
      assert.deepEqual(await code(fields([['a', '1']]), '/raw', { type: MULTIPART }), [400, 'INVALID_MULTIPART']);
      for (const body of [field('a', '1'), 'isto não é multipart', '']) {
        assert.deepEqual(await code(body), [400, 'INVALID_MULTIPART'], JSON.stringify(body));
      }
    });
  });
}

describe('F-57 · multipart(): convivência', () => {
  it('mais partes que limits.parts: 413 TOO_MANY_PARTS', async () => {
    const a = app({ uploads: { limits: { fields: 10, parts: 2 } } });
    await withServer(a, async (server) => {
      const r = await send(
        server,
        '/raw',
        fields([
          ['a', '1'],
          ['b', '2'],
          ['c', '3'],
        ]),
      );
      assert.deepEqual([r.status, r.body.code], [413, 'TOO_MANY_PARTS']);
    });
  });

  it('rota com files não muda, com arquivo (maior que o bodyLimit) e sem arquivo', async () => {
    await withServer(app({ bodyLimit: 256 }), async (server) => {
      const big = await send(server, '/upload', form(field('a', '1'), filePart('doc', 'a.bin', 'x'.repeat(5000))));
      assert.equal(big.status, 200);
      assert.deepEqual(big.body, { body: { a: '1' }, size: 5000 });
      const none = await send(server, '/upload', fields([['a', '1']]));
      assert.deepEqual(none.body, { body: { a: '1' }, size: 0 });
    });
  });

  it('no mesmo app, o JSON continua estrito e o urlencoded() funciona', async () => {
    const a = app({ parsers: { [MULTIPART]: multipart(), 'application/x-www-form-urlencoded': urlencoded() } });
    const json = await a.inject({ method: 'POST', url: '/typed', body: { n: '30', ok: true, tags: ['a'] } });
    assert.equal(json.status, 400);
    const url = await a.inject({
      method: 'POST',
      url: '/typed',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'n=30&ok=true&tags=a',
    });
    assert.equal(url.status, 200);
  });

  it('inject()', async () => {
    const r = await app().inject({ method: 'POST', url: '/raw', headers: { 'content-type': TYPE }, body: fields([['a', '1']]) });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json<{ body: unknown }>().body, { a: '1' });
  });

  it('contracts.standard(): o Zod converte com z.coerce', async () => {
    const zod = { body: z.object({ n: z.coerce.number() }) } satisfies RouteSchemas;
    @Router('/')
    class Zodded {
      @Post('/', zod) create(ctx: Context<typeof zod>) {
        return ctx.body;
      }
    }
    const a = createApp({ logger: false, shutdown: false, contracts: contracts.standard(), parsers: { [MULTIPART]: multipart() } }).mount(
      Zodded,
    );
    const r = await a.inject({ method: 'POST', url: '/', headers: { 'content-type': TYPE }, body: fields([['n', '30']]) });
    assert.deepEqual(r.json(), { n: 30 });
  });

  it('middleware que consome o corpo antes (como o multer): o framework não lê', async () => {
    const a = createApp({ logger: false, shutdown: false, parsers: { [MULTIPART]: multipart() } });
    a.use(async (ctx, next) => {
      let size = 0;
      for await (const chunk of ctx.req) size += (chunk as Buffer).length;
      ctx.state.size = size;
      return next();
    }).mount(Routes);
    await withServer(a, async (server) => {
      const r = await send(server, '/raw', fields([['a', '1']]));
      assert.equal(r.status, 200);
      assert.equal(r.body.body, null);
    });
  });

  it('sem o parser, o corpo segue intacto em ctx.req', async () => {
    const a = createApp({ logger: false, shutdown: false }).mount(Routes);
    await withServer(a, async (server) => {
      assert.deepEqual((await send(server, '/raw', fields([['a', '1']]))).body, { body: null, files: 0, unread: true });
    });
  });

  it('em app.use() e nos guards, o corpo ainda não foi lido; recusa não o lê', async () => {
    let seen: unknown[] = [];
    const a = createApp({ logger: false, shutdown: false, parsers: { [MULTIPART]: multipart() } });
    a.use((ctx, next) => {
      seen = [ctx.body];
      return next();
    });
    a.onError((_err, ctx) => {
      seen.push(ctx.req.readableDidRead);
    });
    a.group(
      {
        guards: [
          (ctx) => {
            seen.push(ctx.req.readableDidRead);
            return false;
          },
        ],
      },
      (g) => g.mount(Routes),
    );
    const r = await a.inject({ method: 'POST', url: '/raw', headers: { 'content-type': TYPE }, body: fields([['a', '1']]) });
    assert.equal(r.status, 403);
    assert.deepEqual(seen, [undefined, false, false]);
  });

  it('csrf(): outro site recebe 403 sem o corpo ser lido, a mesma origem 200', async () => {
    let read: boolean | undefined;
    const a = createApp({ logger: false, shutdown: false, parsers: { [MULTIPART]: multipart() } });
    a.use(csrf());
    a.onError((_err, ctx) => {
      read = ctx.req.readableDidRead;
    });
    a.mount(Routes);
    await withServer(a, async (server) => {
      const body = fields([['a', '1']]);
      const cross = await send(server, '/raw', body, { headers: { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' } });
      assert.equal(cross.status, 403);
      assert.equal(read, false);
      assert.equal((await send(server, '/raw', body, { headers: { 'sec-fetch-site': 'same-origin' } })).status, 200);
    });
  });

  it('depois de uma recusa, a conexão keep-alive continua utilizável', async () => {
    await withServer(app({ bodyLimit: 512 }), async (server) => {
      const agent = new Agent({ keepAlive: true, maxSockets: 1 });
      try {
        for (const [body, status] of [
          [form(filePart('doc', 'a.txt', 'abc')), 400],
          [fields([['a', 'x'.repeat(2000)]]), 413],
        ] as const) {
          for (const chunked of [false, true]) {
            assert.equal((await send(server, '/raw', body, { agent, chunked })).status, status);
            const next = await send(server, '/raw', fields([['a', '1']]), { agent });
            assert.equal(next.status, 200);
            assert.equal(next.reused, true);
          }
        }
      } finally {
        agent.destroy();
      }
    });
  });

  it('um parser próprio do usuário para multipart continua como antes', async () => {
    const a = createApp({ logger: false, shutdown: false, parsers: { [MULTIPART]: (raw) => ({ size: String(raw.length) }) } }).mount(
      Routes,
    );
    const r = await a.inject({ method: 'POST', url: '/raw', headers: { 'content-type': TYPE }, body: END });
    assert.deepEqual(r.json<{ body: unknown }>().body, { size: String(END.length) });
  });

  it('files: {} sem o parser: lê os campos, e o bodyLimit não vale (comportamento da F-46)', async () => {
    const a = createApp({ logger: false, shutdown: false, bodyLimit: 64 }).mount(Routes);
    await withServer(a, async (server) => {
      const r = await send(server, '/only-form', fields([['a', 'x'.repeat(1000)]]));
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, { size: 1000 });
      const f = await send(server, '/only-form', form(filePart('doc', 'a.txt', 'abc')));
      assert.deepEqual([f.status, f.body.code], [400, 'UNEXPECTED_FILE']);
    });
  });

  it('multipart() em outro tipo de mídia falha na criação, e parsers recusa outro objeto', () => {
    assert.throws(() => createApp({ parsers: { 'application/yaml': multipart() } }), /multipart\(\) only works for "multipart\/form-data"/);
    // @ts-expect-error só um parser (função) ou o valor de multipart()
    assert.throws(() => createApp({ parsers: { [MULTIPART]: {} } }), /must be a function/);
  });
});
