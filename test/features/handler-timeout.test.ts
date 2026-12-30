/**
 * F-54: prazo de execução do handler.
 */
import assert from 'node:assert/strict';
import { createReadStream, mkdtempSync, type ReadStream, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { after, before, describe, it, mock } from 'node:test';
import { type Context, createApp, Get, type Logger, Post, RequestAbortedError, type ResponseInfo, Router, Timeout, Type } from 'flowingts';
import { startServer } from '../helpers/server.ts';

// Prazo que estoura sempre: nenhum teste exige que algo termine antes dele.
const SHORT = 30;
// Para o que precisa acontecer antes do prazo, sem depender da carga da máquina.
const MEDIUM = 300;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const never = () => new Promise<never>(() => {});
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    signal.addEventListener('abort', () => resolve(), { once: true });
  });

type Entry = { level: string; obj: unknown; msg: string | undefined };
function recorder() {
  const entries: Entry[] = [];
  const make = (level: string) => (obj: unknown, msg?: string) => {
    entries.push({ level, obj, msg: msg ?? (typeof obj === 'string' ? obj : undefined) });
  };
  const logger: Logger = {
    debug: make('debug'),
    info: make('info'),
    warn: make('warn'),
    error: make('error'),
    child: () => logger,
  };
  return { logger, entries, find: (msg: string) => entries.filter((e) => e.msg === msg) };
}

const unhandled: unknown[] = [];
const onUnhandled = (err: unknown) => unhandled.push(err);
before(() => void process.on('unhandledRejection', onUnhandled));
after(() => void process.off('unhandledRejection', onUnhandled));

const dir = mkdtempSync(join(tmpdir(), 'flowing-timeout-'));
const file = join(dir, 'file.txt');
writeFileSync(file, 'conteudo do arquivo');

/** Monta um app com uma única rota `GET /` cujo handler é `handler`. */
function single(handler: (ctx: Context) => unknown, options: Parameters<typeof createApp>[0] = {}) {
  @Router('/')
  class Routes {
    @Get('/') run(ctx: Context) {
      return handler(ctx);
    }
  }
  const app = createApp({ logger: false, timeouts: { handlerTimeout: SHORT }, ...options });
  app.mount(Routes);
  return app;
}

describe('F-54: prazo do handler', () => {
  it('responde 503 HANDLER_TIMEOUT em Problem Details, com headers de segurança e log', async () => {
    const log = recorder();
    const app = single(never, { logger: log.logger, timeouts: { handlerTimeout: SHORT } });
    const res = await app.inject('/');
    assert.equal(res.status, 503);
    assert.match(String(res.headers['content-type']), /application\/problem\+json/);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.deepEqual(res.json(), {
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      detail: 'Handler timed out',
      code: 'HANDLER_TIMEOUT',
    });
    const [entry, ...rest] = log.find('handler timed out');
    assert.equal(rest.length, 0);
    assert.equal(entry?.level, 'error');
    assert.deepEqual(entry?.obj, { method: 'GET', route: '/', timeoutMs: SHORT });
  });

  it('cancela o ctx.signal com TIMEOUT, inclusive se lido pela primeira vez depois do prazo', async () => {
    let early: AbortSignal | undefined;
    let ctxLate: Context | undefined;
    await single((ctx) => {
      early = ctx.signal;
      return never();
    }).inject('/');
    await single((ctx) => {
      ctxLate = ctx;
      return never();
    }).inject('/');
    for (const signal of [early!, ctxLate!.signal]) {
      assert.equal(signal.aborted, true);
      assert.ok(signal.reason instanceof RequestAbortedError);
      assert.equal(signal.reason.code, 'TIMEOUT');
    }
    assert.equal(ctxLate!.abortReason, 'TIMEOUT');
  });

  it('um handler que rejeita com AbortError ao receber o signal continua 503', async () => {
    const log = recorder();
    const app = single(
      (ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
      { logger: log.logger, timeouts: { handlerTimeout: SHORT } },
    );
    const res = await app.inject('/');
    await sleep(1);
    assert.equal(res.status, 503);
    assert.equal(log.find('handler rejected after its timeout')[0]?.level, 'debug');
    assert.equal(log.find('request failed').length, 0);
  });

  it('descarta resultado, rejeição, ctx.json() e ctx.header() tardios', async () => {
    for (const late of [
      () => ({ late: true }),
      () => {
        throw new Error('late failure');
      },
      (ctx: Context) => ctx.json({ late: true }),
      (ctx: Context) => ctx.header('x-late', '1'),
    ]) {
      const done = deferred();
      const app = single(async (ctx) => {
        await aborted(ctx.signal);
        await sleep(1);
        try {
          return late(ctx);
        } finally {
          done.resolve();
        }
      });
      const res = await app.inject('/');
      await done.promise;
      await sleep(5);
      assert.equal(res.status, 503);
      assert.equal(res.json<{ code: string }>().code, 'HANDLER_TIMEOUT');
    }
    assert.deepEqual(unhandled, []);
  });

  it('o await next() do middleware e o onError (fase handler) veem o erro, e o onError troca a resposta', async () => {
    const seen: unknown[] = [];
    const app = single(never);
    app.use(async (_ctx, next) => {
      try {
        await next();
      } catch (err) {
        seen.push((err as { code?: string }).code);
        throw err;
      }
    });
    app.onError((_err, ctx, phase) => {
      seen.push(phase);
      ctx.status(504).json({ custom: true });
    });
    const res = await app.inject('/');
    assert.equal(res.status, 504);
    assert.deepEqual(res.json(), { custom: true });
    assert.deepEqual(seen, ['HANDLER_TIMEOUT', 'handler']);
  });

  it('com onError assíncrono, vale a primeira resposta e nunca saem duas', async () => {
    const release = deferred();
    const app = single(async (ctx) => {
      await aborted(ctx.signal);
      await sleep(1);
      ctx.json({ first: 'handler' });
      release.resolve();
    });
    app.onError(async (_err, ctx) => {
      await release.promise;
      ctx.status(500).json({ second: true });
    });
    const res = await app.inject('/');
    assert.deepEqual(res.json(), { first: 'handler' });
  });

  it('o onResponse roda uma vez, com 503, outcome aborted e abortReason TIMEOUT', async () => {
    const infos: ResponseInfo[] = [];
    const app = single(never);
    app.onResponse((_ctx, info) => void infos.push(info));
    await app.inject('/');
    await sleep(10);
    assert.equal(infos.length, 1);
    assert.equal(infos[0]?.status, 503);
    assert.equal(infos[0]?.outcome, 'aborted');
    assert.equal(infos[0]?.abortReason, 'TIMEOUT');
    assert.equal(infos[0]?.errorPhase, 'handler');
  });

  it('um erro na resposta de um handler dentro do prazo segue o caminho normal (500, não 503)', async () => {
    @Router('/')
    class Routes {
      @Get('/', { response: { 200: Type.Object({ id: Type.String() }) } }) async run() {
        return {} as never;
      }
    }
    const log = recorder();
    const app = createApp({ logger: log.logger });
    app.mount(Routes);
    const res = await app.inject('/');
    assert.equal(res.status, 500);
    assert.equal(log.find('request failed').length, 1);
  });

  it('o padrão é 30 s', async () => {
    const spy = mock.method(globalThis, 'setTimeout');
    try {
      await single(async () => 'ok', { timeouts: {} }).inject('/');
      assert.ok(spy.mock.calls.some((c) => c.arguments[1] === 30_000));
    } finally {
      spy.mock.restore();
    }
  });

  it('handler síncrono e prazo 0 não criam timer, e o GET síncrono termina antes de o listener retornar', async () => {
    const spy = mock.method(globalThis, 'setTimeout');
    try {
      const sync = single(() => 'ok', { timeouts: { handlerTimeout: 12_345 } });
      const listener = sync.callback();
      const req = new http.IncomingMessage(null as never);
      req.method = 'GET';
      req.url = '/';
      req.headers = { host: 'localhost' };
      const res = new http.ServerResponse(req);
      listener(req, res);
      assert.equal(res.writableEnded, true);
      await sync.inject('/');
      await single(async () => 'ok', { timeouts: { handlerTimeout: 0 } }).inject('/');
      assert.deepEqual(
        spy.mock.calls.map((c) => c.arguments[1]).filter((ms) => ms === 12_345 || ms === 0 || ms === 30_000),
        [],
      );
    } finally {
      spy.mock.restore();
    }
  });

  it('handler concluído ou rejeitado limpa o timer', async () => {
    const set = mock.method(globalThis, 'setTimeout');
    const clear = mock.method(globalThis, 'clearTimeout');
    try {
      for (const handler of [async () => 'ok', async () => Promise.reject(new Error('x'))]) {
        await single(handler, { timeouts: { handlerTimeout: 12_345 } }).inject('/');
      }
      const timers = set.mock.calls.filter((c) => c.arguments[1] === 12_345).map((c) => c.result);
      assert.equal(timers.length, 2);
      for (const timer of timers) assert.ok(clear.mock.calls.some((c) => c.arguments[0] === timer));
    } finally {
      set.mock.restore();
      clear.mock.restore();
    }
  });
});

describe('F-54: precedência e validação', () => {
  /** O prazo armado para a rota: o único `setTimeout` com um valor acima de 1000. */
  async function armed(app: ReturnType<typeof createApp>, url: string): Promise<number | undefined> {
    const spy = mock.method(globalThis, 'setTimeout');
    try {
      const res = await app.inject(url);
      assert.equal(res.status, 200, res.body);
      return spy.mock.calls.map((c) => c.arguments[1] as number).find((ms) => ms > 1000);
    } finally {
      spy.mock.restore();
    }
  }

  @Timeout(5000)
  @Router('/base')
  class Base {
    @Get('/plain') async plain() {
      return 'ok';
    }
    @Timeout(6000) @Get('/method') async method() {
      return 'ok';
    }
    @Timeout(0) @Get('/off') async off() {
      return 'ok';
    }
  }
  @Router('/child')
  class Child extends Base {}
  @Timeout(7000)
  @Router('/override')
  class Override extends Base {
    @Timeout(8000) @Get('/method') override async method() {
      return 'ok';
    }
  }
  @Router('/bare')
  class Bare {
    @Get('/x') async x() {
      return 'ok';
    }
    @Timeout(6000) @Get('/y') async y() {
      return 'ok';
    }
  }
  const make = () => createApp({ logger: false, timeouts: { handlerTimeout: 2000 } });

  it('app < group externo < group interno < mount < classe < método < rota manual', async () => {
    const app = make();
    app.mount(Bare);
    app.group({ prefix: '/g', timeout: 3000 }, (g) => {
      g.mount(Bare);
      g.group({ prefix: '/i', timeout: 3500 }, (i) => i.mount(Bare));
      g.group({ prefix: '/n' }, (n) => n.mount(Bare));
      g.mount(Bare, { prefix: '/m', timeout: 4000 });
    });
    app.mount(Base, { timeout: 4000 }).get('/manual', (r) => r.method, { timeout: 9000 });
    app.mount(Base, { prefix: '/zero', timeout: 4000 }).get('/manual', (r) => r.method, { timeout: 0 });
    assert.equal(await armed(app, '/bare/x'), 2000);
    assert.equal(await armed(app, '/g/bare/x'), 3000);
    assert.equal(await armed(app, '/g/i/bare/x'), 3500);
    assert.equal(await armed(app, '/g/n/bare/x'), 3000);
    assert.equal(await armed(app, '/g/m/x'), 4000);
    assert.equal(await armed(app, '/g/m/y'), 6000);
    assert.equal(await armed(app, '/base/plain'), 5000);
    assert.equal(await armed(app, '/base/method'), 6000);
    assert.equal(await armed(app, '/base/off'), undefined);
    assert.equal(await armed(app, '/base/manual'), 9000);
    assert.equal(await armed(app, '/zero/manual'), undefined);
  });

  it('a subclasse herda o prazo e pode redefinir sem alterar a base', async () => {
    const app = make();
    app.mount(Child);
    app.mount(Override);
    app.mount(Base);
    assert.equal(await armed(app, '/child/plain'), 5000);
    assert.equal(await armed(app, '/child/method'), 6000);
    assert.equal(await armed(app, '/override/plain'), 7000);
    assert.equal(await armed(app, '/override/method'), 8000);
    assert.equal(await armed(app, '/base/plain'), 5000);
    assert.equal(await armed(app, '/base/method'), 6000);
  });

  it('app.static() usa o prazo do grupo', async () => {
    const app = make();
    app.group({ timeout: 3000 }, (g) => g.static('/s', dir));
    app.static('/t', dir);
    assert.equal(await armed(app, '/s/file.txt'), 3000);
    assert.equal(await armed(app, '/t/file.txt'), 2000);
  });

  it('recusa valores inválidos na configuração', () => {
    for (const ms of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 31]) {
      const invalid = /\[flowing\].*invalid timeout/;
      assert.throws(() => createApp({ logger: false, timeouts: { handlerTimeout: ms } }), invalid);
      assert.throws(() => {
        @Timeout(ms)
        class A {}
        void A;
      }, invalid);
      assert.throws(() => make().group({ timeout: ms }, () => {}), invalid);
      assert.throws(() => make().mount(Bare, { timeout: ms }), invalid);
      assert.throws(
        () =>
          make()
            .mount(Bare)
            .get('/z', (r) => r.x, { timeout: ms }),
        invalid,
      );
    }
    assert.doesNotThrow(() => createApp({ logger: false, timeouts: { handlerTimeout: 2 ** 31 - 1 } }));
  });

  it('@Timeout repetido no mesmo alvo é erro no registro', () => {
    assert.throws(() => {
      @Timeout(1)
      @Timeout(2)
      class A {}
      void A;
    }, /declared twice/);
    assert.throws(() => {
      class B {
        @Timeout(1) @Timeout(1) run() {}
      }
      void B;
    }, /declared twice/);
  });
});

describe('F-54: ctx.sendFile() e o prazo', () => {
  it('sendFile() sem await chamado depois do prazo não envia o arquivo, nem com onError assíncrono', async () => {
    for (const asyncOnError of [false, true]) {
      const called = deferred();
      const app = single(async (ctx) => {
        await aborted(ctx.signal);
        await sleep(1);
        void ctx.sendFile(file);
        called.resolve();
      });
      if (asyncOnError) {
        app.onError(async () => {
          await called.promise;
          await sleep(30); // tempo de sobra para um envio indevido acontecer
        });
      }
      const res = await app.inject('/');
      await called.promise;
      assert.equal(res.status, 503);
      assert.equal(res.json<{ code: string }>().code, 'HANDLER_TIMEOUT');
    }
    await sleep(10);
    assert.deepEqual(unhandled, []);
  });

  it('sendFile() num listener de abort não envia nem gera unhandledRejection', async () => {
    const app = single((ctx) => {
      ctx.signal.addEventListener('abort', () => void ctx.sendFile(file));
      return never();
    });
    const res = await app.inject('/');
    await sleep(30);
    assert.equal(res.status, 503);
    assert.deepEqual(unhandled, []);
  });

  it('o onError continua podendo enviar um arquivo depois do prazo', async () => {
    for (const hook of [
      async (_err: unknown, ctx: Context) => {
        await ctx.status(503).sendFile(file);
      },
      (_err: unknown, ctx: Context) => ctx.status(503).sendFile(file),
    ]) {
      const app = single(never);
      app.onError(hook);
      // Arquivo em stream: precisa de um socket de verdade.
      const server = await startServer(app);
      try {
        const res = await fetch(server.url);
        assert.equal(res.status, 503);
        assert.equal(await res.text(), 'conteudo do arquivo');
      } finally {
        await server.close();
      }
    }
  });

  it('um sendFile() que ainda não enviou os headers quando o prazo estoura não envia', async () => {
    for (const awaited of [false, true]) {
      let sent: Promise<void> | undefined;
      const app = single(async (ctx) => {
        await new Promise((resolve) => setImmediate(resolve));
        sent = ctx.sendFile(file);
        // Trava o event loop além do prazo: o timer vence antes de o stat do arquivo ser entregue.
        const until = Date.now() + SHORT * 2;
        while (Date.now() < until);
        if (awaited) await sent;
        await never();
      });
      // Segura o 503 até o sendFile terminar: sem a conferência, ele enviaria o arquivo.
      app.onError(async () => {
        await sent;
      });
      const res = await app.inject('/');
      assert.equal(res.status, 503);
      assert.equal(res.json<{ code: string }>().code, 'HANDLER_TIMEOUT');
    }
    assert.deepEqual(unhandled, []);
  });

  it('um sendFile() pendente sem await com arquivo inexistente não vira unhandledRejection', async () => {
    const app = single(async (ctx) => {
      await new Promise((resolve) => setImmediate(resolve));
      void ctx.sendFile(join(dir, 'nao-existe'));
      const until = Date.now() + SHORT * 2;
      while (Date.now() < until);
      await never();
    });
    const res = await app.inject('/');
    await sleep(20);
    assert.equal(res.status, 503);
    assert.deepEqual(unhandled, []);
  });
});

describe('F-54: streaming, rede e upload', () => {
  it('SSE com handler pendente passa do prazo sem corte nem cancelamento', async () => {
    let signalAborted: boolean | undefined;
    const app = single(
      async (ctx) => {
        const stream = ctx.sse();
        stream.send({ data: 'a' });
        await sleep(MEDIUM * 2);
        signalAborted = ctx.signal.aborted;
        stream.send({ data: 'b' });
        stream.close();
      },
      { timeouts: { handlerTimeout: MEDIUM } },
    );
    const server = await startServer(app);
    try {
      const res = await fetch(server.url);
      const body = await res.text();
      assert.equal(res.status, 200);
      assert.match(body, /data: a[\s\S]*data: b/);
      assert.equal(signalAborted, false);
    } finally {
      await server.close();
    }
  });

  it('NDJSON e Readable passam do prazo sem corte nem cancelamento', async () => {
    let ctxSeen: Context | undefined;
    for (const make of [
      () =>
        (async function* () {
          yield 1;
          await sleep(MEDIUM * 2);
          yield 2;
        })(),
      () =>
        Readable.from(
          (async function* () {
            yield '1\n';
            await sleep(MEDIUM * 2);
            yield '2\n';
          })(),
        ),
    ]) {
      const app = single(
        async (ctx) => {
          ctxSeen = ctx;
          void ctx.signal;
          return make();
        },
        { timeouts: { handlerTimeout: MEDIUM } },
      );
      const server = await startServer(app);
      try {
        const res = await fetch(server.url);
        assert.equal(res.status, 200);
        assert.equal(await res.text(), '1\n2\n');
        assert.equal(ctxSeen!.signal.aborted, false);
      } finally {
        await server.close();
      }
    }
  });

  it('quem já respondeu e segue esperando não é interrompido', async () => {
    const done = deferred();
    let ctxSeen: Context | undefined;
    const app = single(
      async (ctx) => {
        ctxSeen = ctx;
        void ctx.signal;
        ctx.json({ ok: true });
        await sleep(SHORT * 3);
        done.resolve();
      },
      { timeouts: { handlerTimeout: SHORT } },
    );
    const res = await app.inject('/');
    await done.promise;
    assert.equal(res.status, 200);
    assert.equal(ctxSeen!.signal.aborted, false);
  });

  it('cliente que desconectou mantém CLIENT_DISCONNECTED quando o prazo estoura', async () => {
    const started = deferred();
    const log = recorder();
    let ctxSeen: Context | undefined;
    const app = single(
      (ctx) => {
        ctxSeen = ctx;
        void ctx.signal;
        started.resolve();
        return never();
      },
      { logger: log.logger, timeouts: { handlerTimeout: MEDIUM } },
    );
    const server = await startServer(app);
    try {
      const req = http.get(server.url);
      req.on('error', () => {});
      await started.promise;
      req.destroy();
      while (log.find('handler timed out').length === 0) await sleep(5);
      assert.equal(ctxSeen!.abortReason, 'CLIENT_DISCONNECTED');
    } finally {
      await server.close();
    }
  });

  it('body e upload lentos não consomem o prazo', async () => {
    @Router('/')
    class Slow {
      @Post('/body') async body(ctx: Context) {
        return ctx.body;
      }
      @Post('/upload', { files: { doc: { required: true } } }) async upload(ctx: Context) {
        return { size: ctx.file('doc' as never) !== undefined };
      }
    }
    const app = createApp({ logger: false, timeouts: { handlerTimeout: MEDIUM } });
    app.mount(Slow);
    const server = await startServer(app);
    const slowPost = (path: string, type: string, payload: string) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = http.request(
          `${server.url}${path}`,
          { method: 'POST', headers: { 'content-type': type, 'content-length': String(Buffer.byteLength(payload)) } },
          (res) => {
            let body = '';
            res.on('data', (c) => {
              body += c;
            });
            res.on('end', () => resolve({ status: res.statusCode!, body }));
          },
        );
        req.on('error', reject);
        req.write(payload.slice(0, 5));
        setTimeout(() => req.end(payload.slice(5)), MEDIUM * 2);
      });
    try {
      const json = await slowPost('/body', 'application/json', '{"a":1}');
      assert.deepEqual(json, { status: 200, body: '{"a":1}' });
      const multipart = '--x\r\nContent-Disposition: form-data; name="doc"; filename="a.txt"\r\n\r\nabc\r\n--x--\r\n';
      const upload = await slowPost('/upload', 'multipart/form-data; boundary=x', multipart);
      assert.equal(upload.status, 200, upload.body);
    } finally {
      await server.close();
    }
  });
});

describe('F-54: a requisição sempre recebe resposta e nada fica preso', () => {
  it('middleware que trata o timeout sem responder, ou com sendFile() sem await, recebe o 503', async () => {
    for (const handle of [
      () => {},
      (ctx: Context) => {
        ctx.status(503);
        void ctx.sendFile(file);
      },
    ]) {
      const app = single(never);
      app.use(async (ctx, next) => {
        try {
          await next();
        } catch {
          handle(ctx);
        }
      });
      const res = await app.inject('/');
      assert.equal(res.status, 503);
      assert.equal(res.json<{ code: string }>().code, 'HANDLER_TIMEOUT');
    }
  });

  it('o mesmo num middleware de beforeBody, e o sendFile() com await ou .catch() envia o arquivo', async () => {
    for (const handle of [
      async (ctx: Context) => {
        await ctx.status(503).sendFile(file);
      },
      async (ctx: Context) => {
        ctx
          .status(503)
          .sendFile(file)
          .catch(() => {});
      },
    ]) {
      for (const where of ['use', 'beforeBody'] as const) {
        const app = single(never);
        const middleware = async (ctx: Context, next: () => Promise<void>) => {
          try {
            await next();
          } catch {
            await handle(ctx);
          }
        };
        if (where === 'use') app.use(middleware);
        else app.beforeBody({ middlewares: [middleware] });
        const server = await startServer(app);
        try {
          const res = await fetch(server.url);
          assert.equal(res.status, 503);
          assert.equal(await res.text(), 'conteudo do arquivo');
        } finally {
          await server.close();
        }
      }
    }
  });

  it('um Readable devolvido ou enviado depois do prazo é destruído', async () => {
    for (const late of [(_ctx: Context, s: Readable) => s, (ctx: Context, s: Readable) => ctx.send(s)]) {
      const opened = deferred();
      let stream: ReadStream | undefined;
      const app = single(async (ctx) => {
        await aborted(ctx.signal);
        await sleep(1);
        stream = createReadStream(file);
        opened.resolve();
        return late(ctx, stream);
      });
      const res = await app.inject('/');
      await opened.promise;
      await sleep(20);
      assert.equal(res.status, 503);
      assert.equal(stream!.destroyed, true);
    }
  });

  it('ReadableStream e async iterable tardios são encerrados', async () => {
    let cancelled = false;
    let returned = false;
    for (const value of [
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
      {
        [Symbol.asyncIterator]: () => ({
          next: () => never(),
          return: async () => {
            returned = true;
            return { done: true as const, value: undefined };
          },
        }),
      },
    ]) {
      const done = deferred();
      const app = single(async (ctx) => {
        await aborted(ctx.signal);
        await sleep(1);
        done.resolve();
        return value;
      });
      await app.inject('/');
      await done.promise;
      await sleep(5);
    }
    assert.equal(cancelled, true);
    assert.equal(returned, true);
  });

  it('um logger que lança no timer não derruba o processo, e o cliente recebe 503', async () => {
    const broken: Logger = {
      debug: () => {
        throw new Error('logger');
      },
      info: () => {},
      warn: () => {},
      error: () => {
        throw new Error('logger');
      },
      child: () => broken,
    };
    const app = single(
      (ctx) =>
        new Promise((_resolve, reject) => {
          ctx.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
      { logger: broken, timeouts: { handlerTimeout: SHORT } },
    );
    const res = await app.inject('/');
    await sleep(5);
    assert.equal(res.status, 503);
    assert.deepEqual(unhandled, []);
  });

  it('um listener de abort que chama ctx.json(), send() ou redirect() não vence o 503', async () => {
    for (const write of [
      (ctx: Context) => ctx.json({ late: true }),
      (ctx: Context) => ctx.send('late'),
      (ctx: Context) => ctx.redirect('/late'),
    ]) {
      const app = single((ctx) => {
        ctx.signal.addEventListener('abort', () => write(ctx));
        return never();
      });
      const res = await app.inject('/');
      assert.equal(res.status, 503);
      assert.equal(res.json<{ code: string }>().code, 'HANDLER_TIMEOUT');
    }
  });
});
