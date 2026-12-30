/**
 * F-53: `app.beforeBody()`, a etapa antes da leitura do body.
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { describe, it } from 'node:test';
import {
  bearerAuth,
  type Context,
  cors,
  createApp,
  Get,
  type Logger,
  type Middleware,
  Post,
  type RateLimitStore,
  rateLimit,
  Router,
} from 'flowingts';
import { startServer } from '../helpers/server.ts';

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pass: Middleware = (_ctx, next) => next();
const JSON_HEADERS = { 'content-type': 'application/json' };

@Router('/')
class Routes {
  @Get('/') root() {
    return { ok: true };
  }
  @Post('/items') create(ctx: Context) {
    return { body: ctx.body, user: ctx.state.user };
  }
}

/** Socket cru: envia o que for escrito e acumula a resposta, sem completar o corpo sozinho. */
async function rawClient(url: string) {
  const { port } = new URL(url);
  const socket = net.connect(Number(port), '127.0.0.1');
  let received = '';
  let closed = false;
  socket.setEncoding('utf8');
  socket.on('data', (chunk) => {
    received += chunk;
  });
  socket.on('error', () => {});
  socket.on('close', () => {
    closed = true;
  });
  await new Promise<void>((resolve) => socket.once('connect', resolve));
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 400 && !done(); i++) await tick(5);
    assert.ok(done(), `condição não atendida; recebido: ${received}`);
  };
  return {
    socket,
    write: (data: string) => socket.write(data),
    received: () => received,
    closed: () => closed,
    until,
  };
}

const head = (length: number | 'chunked', type = 'application/json') =>
  `POST /items HTTP/1.1\r\nHost: localhost\r\nContent-Type: ${type}\r\n${
    length === 'chunked' ? 'Transfer-Encoding: chunked' : `Content-Length: ${length}`
  }\r\n\r\n`;

function countingStore() {
  const state = { hits: 0, closes: 0 };
  const store: RateLimitStore = {
    hit: (_key, windowMs) => ({ count: ++state.hits, resetAt: Date.now() + windowMs }),
    close: () => {
      state.closes++;
    },
  };
  return { state, store };
}

describe('F-53 · registro', () => {
  it('sem middlewares nem guards falha no registro', () => {
    const app = createApp({ logger: false });
    const message = /beforeBody\(\): pass "middlewares" or "guards"/;
    assert.throws(() => app.beforeBody({}), message);
    assert.throws(() => app.beforeBody({ middlewares: [], guards: [] }), message);
  });

  it('funciona encadeado depois de mount()', async () => {
    const app = createApp({ logger: false });
    app.mount(Routes).beforeBody({ guards: [() => false] });
    assert.equal((await app.inject('/')).status, 403);
  });

  it('o store de um rateLimit() em beforeBody recebe close() no app.close() (S-13)', async () => {
    const { state, store } = countingStore();
    const limiter = rateLimit({ store, max: 10 });
    const app = createApp({ logger: false })
      .beforeBody({ middlewares: [limiter] })
      .use(limiter)
      .mount(Routes);
    await app.inject('/');
    await app.close();
    assert.equal(state.closes, 1);
  });
});

describe('F-53 · ordem do pipeline', () => {
  it('middlewares → guards → body → globais → rota, na ordem das chamadas e antes de qualquer use()', async () => {
    const order: string[] = [];
    const mw =
      (name: string): Middleware =>
      async (ctx, next) => {
        order.push(`${name}:${ctx.body === undefined ? 'sem body' : 'com body'}`);
        await next();
        order.push(`${name}:fim`);
      };
    const guard = (name: string) => (ctx: Context) => {
      order.push(`${name}:${ctx.body === undefined ? 'sem body' : 'com body'}`);
      return true;
    };
    const app = createApp({ logger: false })
      .use(mw('global'))
      .beforeBody({ guards: [guard('g1')], middlewares: [mw('m1')] })
      .beforeBody({ middlewares: [mw('m2')] })
      .mount(Routes);
    const res = await app.inject({ method: 'POST', url: '/items', body: { a: 1 } });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json(), { body: { a: 1 } });
    await tick(10); // o código depois do `next()` roda após a resposta
    assert.deepEqual(order, ['m1:sem body', 'g1:sem body', 'm2:sem body', 'global:com body', 'global:fim', 'm2:fim', 'm1:fim']);
  });

  it('Host inválido e healthcheck não chegam à etapa; OpenAPI e 404 chegam', async () => {
    const seen: string[] = [];
    const app = createApp({ logger: false, allowedHosts: ['localhost'] })
      .health()
      .openapi()
      .beforeBody({
        middlewares: [
          (ctx, next) => {
            seen.push(ctx.path);
            return next();
          },
        ],
      });
    assert.equal((await app.inject({ url: '/x', headers: { host: 'evil.example' } })).status, 400);
    assert.equal((await app.inject('/livez')).status, 200);
    assert.equal((await app.inject('/openapi.json')).status, 200);
    assert.equal((await app.inject('/nada')).status, 404);
    assert.deepEqual(seen, ['/openapi.json', '/nada']);
  });

  it('o body chega inteiro depois de uma espera assíncrona, pela rede', async () => {
    let before: unknown = 'não rodou';
    const app = createApp({ logger: false })
      .beforeBody({
        middlewares: [
          async (ctx, next) => {
            await tick(100);
            before = ctx.body;
            await next();
          },
        ],
      })
      .mount(Routes);
    const server = await startServer(app);
    try {
      const data = 'x'.repeat(500_000);
      const res = await fetch(`${server.url}/items`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ data }) });
      assert.equal(res.status, 200);
      assert.equal(((await res.json()) as { body: { data: string } }).body.data, data);
      assert.equal(before, undefined);
    } finally {
      await server.close();
    }
  });
});

describe('F-53 · recusa sem ler o body', () => {
  it('rateLimit() conta JSON inválido, body acima do limite e body parcial', async () => {
    const { state, store } = countingStore();
    const app = createApp({ logger: false, bodyLimit: 100 })
      .beforeBody({ middlewares: [rateLimit({ store, max: 3 })] })
      .mount(Routes);
    const post = (body: string) => app.inject({ method: 'POST', url: '/items', headers: JSON_HEADERS, body });
    assert.equal((await post('{')).status, 400);
    assert.equal((await post(JSON.stringify('x'.repeat(200)))).status, 413);
    const server = await startServer(app);
    try {
      const partial = await rawClient(server.url);
      partial.write(`${head(50)}{"a":`);
      await partial.until(() => state.hits === 3);
      partial.socket.destroy();
      assert.equal((await post('{}')).status, 429);
    } finally {
      await server.close();
    }
  });

  it('responde sem esperar o fim do corpo, com Connection: close, e o parser não é chamado', async () => {
    let parsed = 0;
    const app = createApp({
      logger: false,
      parsers: {
        'application/yaml': () => {
          parsed++;
          return {};
        },
      },
    })
      .beforeBody({ guards: [(ctx) => ctx.method !== 'POST'] })
      .mount(Routes);
    const server = await startServer(app);
    try {
      for (const length of [50_000_000, 'chunked'] as const) {
        const client = await rawClient(server.url);
        client.write(head(length, 'application/yaml'));
        client.write(length === 'chunked' ? '1\r\na\r\n' : 'a: 1');
        await client.until(client.closed);
        assert.match(client.received(), /^HTTP\/1\.1 403 /);
        assert.match(client.received(), /\r\nConnection: close\r\n/i);
      }
      assert.equal(parsed, 0);
    } finally {
      await server.close();
    }
  });

  it('o header já está definido quando o onError roda', async () => {
    let header: unknown;
    const app = createApp({ logger: false })
      .beforeBody({ guards: [() => false] })
      .onError((_err, ctx) => {
        header = ctx.res.getHeader('connection');
      });
    const server = await startServer(app);
    try {
      const client = await rawClient(server.url);
      client.write(head(1000));
      await client.until(client.closed);
      assert.equal(header, 'close');
    } finally {
      await server.close();
    }
  });

  it('um erro depois da etapa (middleware global) não fecha a conexão por conta própria', async () => {
    const app = createApp({ logger: false })
      .beforeBody({ middlewares: [pass] })
      .use((ctx) => ctx.throw(403, 'no'))
      .mount(Routes);
    const server = await startServer(app);
    try {
      const client = await rawClient(server.url);
      client.write(head(100, 'text/plain'));
      await client.until(() => client.received().includes('FORBIDDEN') || client.received().includes('403'));
      assert.doesNotMatch(client.received(), /\r\nConnection: close\r\n/i);
      client.socket.destroy();
    } finally {
      await server.close();
    }
  });

  it('corpo pequeno já recebido mantém o keep-alive, e o inject() não é tratado como pendente', async () => {
    const app = createApp({ logger: false }).beforeBody({ guards: [() => false] });
    const injected = await app.inject({ method: 'POST', url: '/items', body: { a: 1 } });
    assert.equal(injected.status, 403);
    assert.equal(injected.headers.connection, undefined);

    const server = await startServer(app);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const sockets = new Set<net.Socket>();
      const send = () =>
        new Promise<http.IncomingMessage>((resolve, reject) => {
          const req = http.request(`${server.url}/items`, { method: 'POST', agent, headers: JSON_HEADERS }, (res) => {
            res.resume();
            res.on('end', () => resolve(res));
          });
          req.on('socket', (socket) => sockets.add(socket));
          req.on('error', reject);
          req.end('{"a":1}');
        });
      for (let i = 0; i < 2; i++) {
        const res = await send();
        assert.equal(res.statusCode, 403);
        assert.equal(res.headers.connection, 'keep-alive');
      }
      assert.equal(sockets.size, 1);
    } finally {
      agent.destroy();
      await server.close();
    }
  });
});

describe('F-53 · middlewares e guards nativos', () => {
  const app = createApp({ logger: false, bodyLimit: 20 })
    .beforeBody({
      middlewares: [cors({ origin: 'https://app.example' })],
      guards: [bearerAuth({ verify: (token) => token === 'ok' && { id: 7 } })],
    })
    .mount(Routes);
  const post = (body: string, token?: string) =>
    app.inject({
      method: 'POST',
      url: '/items',
      headers: { ...JSON_HEADERS, origin: 'https://app.example', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body,
    });

  it('bearerAuth() responde 401 antes do 400/413, e o usuário chega ao handler', async () => {
    for (const body of ['{', JSON.stringify('x'.repeat(50))]) {
      const res = await post(body);
      assert.equal(res.status, 401);
      assert.match(String(res.headers['www-authenticate']), /^Bearer /);
    }
    assert.deepEqual((await post('{}', 'ok')).json(), { body: {}, user: { id: 7 } });
  });

  it('cors() põe os headers no 400 de JSON inválido e no 413', async () => {
    for (const [body, status] of [
      ['{', 400],
      [JSON.stringify('x'.repeat(50)), 413],
    ] as const) {
      const res = await post(body, 'ok');
      assert.equal(res.status, status);
      assert.equal(res.headers['access-control-allow-origin'], 'https://app.example');
    }
  });
});

describe('F-53 · erros e cadeia interrompida', () => {
  it('fases do onError e um onResponse por requisição', async () => {
    const phases: string[] = [];
    let responses = 0;
    const app = createApp({ logger: false })
      .beforeBody({
        middlewares: [
          (ctx, next) => {
            if (ctx.path === '/mw') ctx.throw(418, 'mw');
            return next();
          },
        ],
        guards: [(ctx) => ctx.path !== '/guard'],
      })
      .beforeBody({
        middlewares: [
          (ctx, next) => {
            if (ctx.path === '/after-guard') ctx.throw(418, 'mw');
            return next();
          },
        ],
      })
      .onError((_err, _ctx, phase) => {
        phases.push(phase);
      })
      .onResponse(() => {
        responses++;
      });
    const post = (url: string) => app.inject({ method: 'POST', url, headers: JSON_HEADERS, body: '{' });
    for (const url of ['/mw', '/guard', '/after-guard', '/body']) await post(url);
    await tick(10);
    assert.deepEqual(phases, ['middleware', 'guard', 'middleware', 'validation']);
    assert.equal(responses, 4);
  });

  it('sem next() nem resposta: 404 com aviso no log', async () => {
    const warnings: string[] = [];
    const logger: Logger = {
      debug: () => {},
      info: () => {},
      warn: (_obj: unknown, msg?: string) => {
        warnings.push(msg ?? '');
      },
      error: () => {},
      child: () => logger,
    };
    const app = createApp({ logger })
      .beforeBody({ middlewares: [() => {}] })
      .mount(Routes);
    assert.equal((await app.inject('/')).status, 404);
    assert.equal(warnings.length, 1);
  });

  it('resposta seguida de next(): o body não é lido, e nem os globais nem a rota rodam', async () => {
    let ran = 0;
    const app = createApp({ logger: false })
      .beforeBody({
        middlewares: [
          async (ctx, next) => {
            ctx.status(202).json({ queued: true });
            await next();
          },
        ],
      })
      .use((_ctx, next) => {
        ran++;
        return next();
      })
      .mount(Routes);
    // JSON inválido: se o body fosse lido, haveria um erro no onError.
    let errors = 0;
    app.onError(() => {
      errors++;
    });
    const res = await app.inject({ method: 'POST', url: '/items', headers: JSON_HEADERS, body: '{' });
    assert.equal(res.status, 202);
    assert.equal(ran, 0);
    assert.equal(errors, 0);
  });
});

describe('F-53 · sem beforeBody', () => {
  it('um GET com handler síncrono termina antes de o listener retornar', async () => {
    const listener = createApp({ logger: false }).mount(Routes).callback();
    let ended: boolean | undefined;
    const server = http.createServer((req, res) => {
      listener(req, res);
      ended = res.writableEnded;
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as net.AddressInfo;
      await (await fetch(`http://127.0.0.1:${port}/`)).text();
      assert.equal(ended, true);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  it('um middleware em beforeBody não muda o resultado de um app que só passa adiante', async () => {
    const app = createApp({ logger: false })
      .beforeBody({ middlewares: [pass] })
      .mount(Routes);
    assert.deepEqual((await app.inject({ method: 'POST', url: '/items', body: [1] })).json(), { body: [1] });
  });
});
