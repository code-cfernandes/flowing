import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it, mock } from 'node:test';
import { type Context, createApp, Get, Post, Router, Type } from 'flowingts';

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** Abre uma requisição e acumula o corpo conforme chega, sem esperar o fim. */
function open(url: string, headers: Record<string, string> = {}) {
  let body = '';
  let res: http.IncomingMessage | undefined;
  const req = http.get(url, { headers }, (r) => {
    res = r;
    r.setEncoding('utf8');
    r.on('data', (c: string) => (body += c));
  });
  req.on('error', () => {});
  const ended = new Promise<void>((resolve) => req.on('close', () => resolve()));
  return {
    get body() {
      return body;
    },
    get res() {
      return res;
    },
    abort: () => req.destroy(),
    ended,
  };
}

const events: { closed: number; aborted: number } = { closed: 0, aborted: 0 };
let push: ((data: unknown) => void) | undefined;

@Router('/')
class Live {
  @Get('/sse') sse(ctx: Context) {
    const stream = ctx.sse({ heartbeatMs: 30, retry: 2000 });
    stream.send({ event: 'hello', id: '1', data: { last: stream.lastEventId ?? null } });
    stream.send('linha 1\nlinha 2');
    push = (data) => stream.send({ data });
    stream.onClose(() => {
      events.closed++;
    });
    ctx.signal.addEventListener('abort', () => {
      events.aborted++;
    });
  }
  @Get('/inject') inject(ctx: Context) {
    const stream = ctx.sse({ heartbeatMs: 0 });
    stream.send({ event: 'ok\ndata: forjado', data: 1 });
  }
  @Get('/ndjson') async *ndjson() {
    for (let i = 1; i <= 3; i++) yield { i };
  }
  @Get('/typed', { response: { 200: { contentType: 'application/x-ndjson', schema: Type.Object({ id: Type.Number() }) } } })
  async *typed() {
    yield { id: 1, password: 'x' };
  }
  @Get('/wrong', { response: { 200: Type.Array(Type.Object({ id: Type.Number() })) } })
  async *wrong() {
    yield { id: 1 };
  }
  @Get('/endless') async *endless(ctx: Context) {
    let i = 0;
    try {
      while (true) {
        yield { i: i++ };
        await tick(5);
      }
    } finally {
      events.closed += ctx.signal.aborted ? 100 : 0;
    }
  }
}

async function listen() {
  const app = createApp({ logger: false, shutdown: false }).mount(Live);
  const server = await app.listen(0);
  return { app, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe('ctx.sse()', () => {
  it('headers, retry, eventos com id e multilinha, heartbeat e Last-Event-ID', async () => {
    const { app, url } = await listen();
    try {
      const c = open(`${url}/sse`, { 'last-event-id': '41' });
      await tick(80);
      assert.equal(c.res?.headers['content-type'], 'text/event-stream; charset=utf-8');
      assert.equal(c.res?.headers['cache-control'], 'no-cache, no-transform');
      assert.equal(c.res?.headers['x-accel-buffering'], 'no');
      assert.ok(c.body.startsWith('retry: 2000\n\n'));
      assert.ok(c.body.includes('event: hello\nid: 1\ndata: {"last":"41"}\n\n'));
      assert.ok(c.body.includes('data: linha 1\ndata: linha 2\n\n'));
      assert.ok(c.body.includes(': ping\n\n'), 'heartbeat');
      push?.({ n: 1 });
      await tick(10);
      assert.ok(c.body.includes('data: {"n":1}\n\n'));
      c.abort();
      await tick(20);
    } finally {
      await app.close();
    }
  });

  it('desconexão do cliente cancela ctx.signal e chama onClose', async () => {
    events.closed = 0;
    events.aborted = 0;
    const { app, url } = await listen();
    try {
      const c = open(`${url}/sse`);
      await tick(30);
      c.abort();
      await tick(30);
      assert.equal(events.closed, 1);
      assert.equal(events.aborted, 1);
    } finally {
      await app.close();
    }
  });

  it('o shutdown fecha as conexões SSE na hora, sem esperar o prazo', async () => {
    events.closed = 0;
    const { app, url } = await listen();
    const c = open(`${url}/sse`);
    await tick(30);
    const started = Date.now();
    await app.close(5_000);
    await c.ended;
    assert.ok(Date.now() - started < 1_000, `fechou em ${Date.now() - started}ms`);
    assert.equal(events.closed, 1);
  });

  it('quebra de linha em event/id é recusada (injeção de eventos)', async () => {
    const error = mock.method(console, 'error', () => {});
    try {
      const app = createApp().mount(Live);
      const res = await app.inject('/inject');
      assert.ok(!res.body.includes('forjado'));
    } finally {
      error.mock.restore();
    }
  });
});

describe('async iterable → NDJSON', () => {
  it('uma linha JSON por item', async () => {
    const res = await createApp({ logger: false }).mount(Live).inject('/ndjson');
    assert.equal(res.headers['content-type'], 'application/x-ndjson');
    assert.equal(res.body, '{"i":1}\n{"i":2}\n{"i":3}\n');
  });

  it('com schema por item, os campos não declarados são removidos', async () => {
    const res = await createApp({ logger: false }).mount(Live).inject('/typed');
    assert.equal(res.body, '{"id":1}\n');
  });

  it('rota com schema JSON que retorna um iterable: 500 com orientação no log', async () => {
    const error = mock.method(console, 'error', () => {});
    try {
      const res = await createApp().mount(Live).inject('/wrong');
      assert.equal(res.status, 500);
      assert.match(String((error.mock.calls[0]!.arguments[1] as { err: Error }).err.message), /streamed as NDJSON/);
    } finally {
      error.mock.restore();
    }
  });

  it('cliente que desconecta interrompe o generator (finally roda)', async () => {
    events.closed = 0;
    const { app, url } = await listen();
    try {
      const c = open(`${url}/endless`);
      await tick(40);
      assert.ok(c.body.includes('{"i":0}'));
      c.abort();
      await tick(40);
      assert.ok(events.closed >= 1, 'o finally do generator rodou');
    } finally {
      await app.close();
    }
  });

  it('o shutdown encerra NDJSON infinito sem esperar o prazo', async () => {
    const { app, url } = await listen();
    const c = open(`${url}/endless`);
    await tick(30);
    const started = Date.now();
    await app.close(5_000);
    await c.ended;
    assert.ok(Date.now() - started < 1_000);
  });
});

describe('0.12.1 · bordas do streaming', () => {
  it('ctx.signal acessado depois de uma desconexão já ocorrida nasce cancelado', async () => {
    let aborted: boolean | undefined;
    @Router('/')
    class Late {
      @Get('/late') async late(ctx: Context) {
        await tick(60); // o cliente desconecta durante este await
        aborted = ctx.signal.aborted;
        return 'x';
      }
    }
    const app = createApp({ logger: false, shutdown: false }).mount(Late);
    const server = await app.listen(0);
    try {
      const c = open(`http://127.0.0.1:${(server.address() as AddressInfo).port}/late`);
      await tick(15);
      c.abort();
      await tick(120);
      assert.equal(aborted, true);
    } finally {
      await app.close();
    }
  });

  it('SSE: heartbeatMs e retry precisam ser inteiros não negativos; id sem U+0000; data obrigatório', async () => {
    const outcomes: string[] = [];
    @Router('/')
    class Bad {
      @Get('/s') s(ctx: Context) {
        for (const opts of [{ heartbeatMs: -1 }, { heartbeatMs: 1.5 }, { retry: -100 }]) {
          try {
            ctx.sse(opts);
            outcomes.push('aceito');
          } catch (e) {
            outcomes.push(/between 0 and /.test((e as Error).message) ? 'ok' : 'outro');
          }
        }
        const stream = ctx.sse({ heartbeatMs: 0 });
        for (const ev of [{ retry: -1, data: 'x' }, { id: 'a\0b', data: 'x' }, { data: undefined }]) {
          try {
            stream.send(ev);
            outcomes.push('aceito');
          } catch {
            outcomes.push('ok');
          }
        }
        stream.send({ data: '' });
        stream.close();
      }
    }
    const res = await createApp({ logger: false }).mount(Bad).inject('/s');
    assert.deepEqual(outcomes, ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    assert.equal(res.body, 'data: \n\n', 'só o evento válido foi escrito');
  });
});

describe('0.12.2 · SSE e signal', () => {
  it('ctx.sse() depois de uma desconexão já ocorrida fecha na hora e chama onClose', async () => {
    let closed: boolean | undefined;
    let onCloseCalled = false;
    @Router('/')
    class Late {
      @Get('/late') async late(ctx: Context) {
        await tick(60);
        const stream = ctx.sse({ heartbeatMs: 10 });
        stream.onClose(() => {
          onCloseCalled = true;
        });
        closed = stream.closed;
      }
    }
    const app = createApp({ logger: false, shutdown: false }).mount(Late);
    const server = await app.listen(0);
    try {
      const c = open(`http://127.0.0.1:${(server.address() as AddressInfo).port}/late`);
      await tick(15);
      c.abort();
      await tick(120);
      assert.equal(closed, true);
      assert.equal(onCloseCalled, true);
    } finally {
      await app.close();
    }
  });

  it('inject() de uma resposta bem-sucedida não cancela o ctx.signal', async () => {
    let signal: AbortSignal | undefined;
    @Router('/')
    class Ok {
      @Get('/ok') ok(ctx: Context) {
        signal = ctx.signal;
        return { ok: true };
      }
    }
    await createApp({ logger: false }).mount(Ok).inject('/ok');
    await tick(20);
    assert.equal(signal?.aborted, false);
  });

  it('heartbeatMs e retry acima do limite dos timers são recusados', async () => {
    const outcomes: string[] = [];
    @Router('/')
    class Big {
      @Get('/b') b(ctx: Context) {
        for (const opts of [{ heartbeatMs: 3_000_000_000 }, { retry: 2_147_483_648 }]) {
          try {
            ctx.sse(opts);
            outcomes.push('aceito');
          } catch (e) {
            outcomes.push(/between 0 and 2147483647/.test((e as Error).message) ? 'ok' : 'outro');
          }
        }
        ctx.sse({ heartbeatMs: 2_147_483_647 }).close();
      }
    }
    await createApp({ logger: false }).mount(Big).inject('/b');
    assert.deepEqual(outcomes, ['ok', 'ok']);
  });

  it('data que não vira JSON gera erro claro e não escreve evento parcial', async () => {
    const messages: string[] = [];
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    @Router('/')
    class D {
      @Get('/d') d(ctx: Context) {
        const stream = ctx.sse({ heartbeatMs: 0 });
        for (const data of [Symbol('x'), () => 1, 10n, cyclic]) {
          try {
            stream.send({ event: 'e', data });
          } catch (e) {
            messages.push((e as Error).message);
          }
        }
        stream.send({ data: { ok: true } });
        stream.close();
      }
    }
    const res = await createApp({ logger: false }).mount(D).inject('/d');
    assert.equal(messages.length, 4);
    assert.ok(
      messages.every((m) => m.includes('"data"') && m.includes('JSON-serializable')),
      messages.join(' | '),
    );
    assert.equal(res.body, 'data: {"ok":true}\n\n', 'nenhum evento parcial');
  });
});

// B-15: os passos são sincronizados por eventos, sem esperas fixas, para não oscilar sob carga.
describe('B-15 · ctx.signal depois que o body é lido', () => {
  const body = { body: Type.Object({ n: Type.Number() }) };
  const json = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"n":1}' };
  const state = (ctx: Context) => ({ aborted: ctx.signal.aborted, reason: ctx.abortReason ?? null });
  const active = { aborted: false, reason: null };
  const gone = { aborted: true, reason: 'CLIENT_DISCONNECTED' };

  let entered = Promise.withResolvers<void>();
  let seen = Promise.withResolvers<ReturnType<typeof state>>();
  const reset = () => {
    entered = Promise.withResolvers();
    seen = Promise.withResolvers();
  };

  @Router('/')
  class Posts {
    @Post('/json', body) async json(ctx: Context) {
      const before = state(ctx);
      await tick();
      return { before, after: state(ctx) };
    }
    @Post('/upload', { files: { arq: {} } }) upload(ctx: Context) {
      return state(ctx);
    }
    @Post('/sse', body) async sse(ctx: Context) {
      const stream = ctx.sse({ heartbeatMs: 0 });
      stream.send({ data: 1 });
      await tick();
      stream.send({ data: 2 });
      stream.close();
    }
    @Post('/ndjson', body) async *ndjson() {
      for (let i = 1; i <= 3; i++) {
        await tick();
        yield { i };
      }
    }
    @Post('/late', body) async late(ctx: Context) {
      const closed = once(ctx.res, 'close');
      entered.resolve();
      await closed;
      seen.resolve(state(ctx));
    }
    @Post('/listening', body) async listening(ctx: Context) {
      const before = state(ctx);
      ctx.signal.addEventListener('abort', () => seen.resolve(state(ctx)), { once: true });
      entered.resolve();
      if (before.aborted) seen.reject(new Error('o signal nasceu cancelado'));
      await seen.promise;
    }
  }

  const app = createApp({ logger: false, shutdown: false }).mount(Posts);
  app.onError((_err, ctx) => seen.resolve(state(ctx)));
  let server: http.Server;
  let url = '';

  before(async () => {
    server = (await app.listen(0)) as http.Server;
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await app.close(0);
  });

  it('POST JSON com o cliente conectado: signal ativo (listen e inject)', async () => {
    const expected = { before: active, after: active };
    assert.deepEqual(await (await fetch(`${url}/json`, json)).json(), expected);
    assert.deepEqual((await app.inject({ method: 'POST', url: '/json', body: { n: 1 } })).json(), expected);
  });

  it('upload com files e o cliente conectado: signal ativo (listen e inject)', async () => {
    const form = new FormData();
    form.append('arq', new Blob(['abc']), 'a.txt');
    const encoded = new Response(form);
    const headers = { 'content-type': encoded.headers.get('content-type') ?? '' };
    const payload = Buffer.from(await encoded.arrayBuffer());
    const real = await fetch(`${url}/upload`, { method: 'POST', headers, body: payload });
    assert.deepEqual(await real.json(), active);
    const injected = await app.inject({ method: 'POST', url: '/upload', headers, body: payload });
    assert.deepEqual(injected.json(), active);
  });

  it('POST com ctx.sse() entrega os eventos (listen e inject)', async () => {
    const expected = 'data: 1\n\ndata: 2\n\n';
    assert.equal(await (await fetch(`${url}/sse`, json)).text(), expected);
    assert.equal((await app.inject({ method: 'POST', url: '/sse', body: { n: 1 } })).body, expected);
  });

  it('POST com NDJSON entrega todas as linhas (listen e inject)', async () => {
    const expected = '{"i":1}\n{"i":2}\n{"i":3}\n';
    assert.equal(await (await fetch(`${url}/ndjson`, json)).text(), expected);
    assert.equal((await app.inject({ method: 'POST', url: '/ndjson', body: { n: 1 } })).body, expected);
  });

  /** Envia o body inteiro e derruba a conexão quando o handler já o recebeu. */
  async function postThenDisconnect(path: string) {
    reset();
    const req = http.request(`${url}${path}`, { method: 'POST', headers: json.headers });
    req.on('error', () => {});
    req.end(json.body);
    await entered.promise;
    req.destroy();
    return seen.promise;
  }

  it('queda depois do body lido, antes do primeiro acesso: o signal nasce cancelado', async () => {
    assert.deepEqual(await postThenDisconnect('/late'), gone);
  });

  it('queda depois do body lido, com o signal já acessado: o evento abort dispara', async () => {
    assert.deepEqual(await postThenDisconnect('/listening'), gone);
  });

  it('queda no meio do body: signal cancelado no onError', async () => {
    reset();
    // O servidor já recebeu os headers, e o corpo declarado nunca chega inteiro.
    server.once('request', () => entered.resolve());
    const req = http.request(`${url}/json`, { method: 'POST', headers: { ...json.headers, 'content-length': '100' } });
    req.on('error', () => {});
    req.write('{"n":');
    await entered.promise;
    req.destroy();
    assert.deepEqual(await seen.promise, gone);
  });

  describe('HTTP/2 com app.callback()', () => {
    const h2 = http2.createServer(app.callback() as unknown as (req: http2.Http2ServerRequest, res: http2.Http2ServerResponse) => void);
    let client: http2.ClientHttp2Session;

    before(async () => {
      await new Promise<void>((resolve) => h2.listen(0, '127.0.0.1', resolve));
      client = http2.connect(`http://127.0.0.1:${(h2.address() as AddressInfo).port}`);
    });
    after(async () => {
      client.close();
      await new Promise((resolve) => h2.close(resolve));
    });

    const post = (path: string) => {
      const stream = client.request({ ':method': 'POST', ':path': path, 'content-type': 'application/json' });
      stream.on('error', () => {});
      stream.setEncoding('utf8');
      stream.end(json.body);
      return stream;
    };

    it('POST conectado: signal ativo', async () => {
      let data = '';
      const stream = post('/json');
      stream.on('data', (chunk) => {
        data += chunk;
      });
      await once(stream, 'end');
      assert.deepEqual(JSON.parse(data), { before: active, after: active });
    });

    it('stream cancelado depois do body lido, antes do primeiro acesso: signal cancelado', async () => {
      reset();
      const stream = post('/late');
      await entered.promise;
      stream.close(http2.constants.NGHTTP2_CANCEL);
      assert.deepEqual(await seen.promise, gone);
    });
  });
});
