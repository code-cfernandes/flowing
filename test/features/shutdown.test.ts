import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { type AddressInfo, connect } from 'node:net';
import { describe, it, mock } from 'node:test';
import { type Context, createApp, Get, Router } from 'flowingts';

// O handler avisa quando começou, para o teste enviar o sinal com a requisição de fato em andamento.
let markStarted: () => void = () => {};
@Router('/s')
class Slow {
  @Get('/') async slow() {
    markStarted();
    await new Promise((r) => setTimeout(r, 120));
    return { done: true };
  }
}

const count = (signal: NodeJS.Signals) => process.listenerCount(signal);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe('F-07 · graceful shutdown', () => {
  it('listen() registra SIGINT/SIGTERM e close() remove', async () => {
    const before = [count('SIGINT'), count('SIGTERM')];
    const app = createApp({ logger: false, shutdown: { exit: false } });
    await app.listen(0);
    assert.deepEqual([count('SIGINT'), count('SIGTERM')], [before[0]! + 1, before[1]! + 1]);
    await app.close();
    assert.deepEqual([count('SIGINT'), count('SIGTERM')], before);
  });

  it('vários apps compartilham um único listener por sinal', async () => {
    const before = count('SIGTERM');
    const a = createApp({ logger: false, shutdown: { exit: false } });
    const b = createApp({ logger: false, shutdown: { exit: false } });
    await a.listen(0);
    await b.listen(0);
    assert.equal(count('SIGTERM'), before + 1);
    await a.close();
    assert.equal(count('SIGTERM'), before + 1, 'b ainda está ouvindo');
    await b.close();
    assert.equal(count('SIGTERM'), before);
  });

  it('shutdown: false, inject() e callback() não registram listeners', async () => {
    const before = count('SIGTERM');
    const app = createApp({ logger: false, shutdown: false });
    await app.listen(0);
    await createApp({ logger: false }).inject('/x');
    createApp({ logger: false }).callback();
    assert.equal(count('SIGTERM'), before);
    await app.close();
  });

  it('no sinal: espera a requisição em andamento, fecha e chama onShutdown', async () => {
    const calls: string[] = [];
    const app = createApp({
      logger: false,
      shutdown: {
        exit: false,
        onShutdown: (signal) => {
          calls.push(`onShutdown:${signal}`);
        },
      },
    }).mount(Slow);
    const server = await app.listen(0);
    const { port } = server.address() as AddressInfo;

    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const pending = fetch(`http://127.0.0.1:${port}/s`).then(async (r) => {
      calls.push('response');
      return r.json();
    });
    await started;
    process.emit('SIGTERM');
    assert.deepEqual(await pending, { done: true }, 'requisição em andamento termina');
    // Espera o encerramento terminar (servidor fechado e onShutdown chamado), sem depender de um tempo fixo.
    for (let i = 0; i < 100 && (server.listening || calls.length < 2); i++) await tick(10);
    // O servidor termina a resposta, fecha e só então chama o onShutdown; o cliente pode terminar de ler depois.
    assert.deepEqual([...calls].sort(), ['onShutdown:SIGTERM', 'response']);
    assert.equal(server.listening, false);
    await assert.rejects(fetch(`http://127.0.0.1:${port}/s`), 'não aceita novas conexões');
  });

  it('sinais configuráveis', async () => {
    const before = [count('SIGINT'), count('SIGUSR2')];
    const app = createApp({ logger: false, shutdown: { exit: false, signals: ['SIGUSR2'] } });
    await app.listen(0);
    assert.deepEqual([count('SIGINT'), count('SIGUSR2')], [before[0], before[1]! + 1]);
    await app.close();
  });

  it('sai com 0 por padrão e com 1 se o onShutdown falhar', async () => {
    const exit = mock.method(process, 'exit', (() => undefined) as never);
    try {
      const ok = createApp({ logger: false });
      await ok.listen(0);
      process.emit('SIGTERM');
      await tick(50);
      assert.deepEqual(exit.mock.calls.at(-1)?.arguments, [0]);

      const bad = createApp({
        logger: false,
        shutdown: {
          onShutdown: () => {
            throw new Error('db');
          },
        },
      });
      await bad.listen(0);
      process.emit('SIGTERM');
      await tick(50);
      assert.deepEqual(exit.mock.calls.at(-1)?.arguments, [1]);
    } finally {
      exit.mock.restore();
    }
  });

  it('segundo sinal durante o encerramento força a saída com 1', async () => {
    const exit = mock.method(process, 'exit', (() => undefined) as never);
    try {
      const app = createApp({
        logger: false,
        shutdown: {
          onShutdown: async () => {
            await tick(100);
          },
        },
      });
      await app.listen(0);
      process.emit('SIGINT');
      await tick(10);
      process.emit('SIGINT');
      assert.deepEqual(exit.mock.calls[0]?.arguments, [1]);
      await tick(150);
    } finally {
      exit.mock.restore();
    }
  });
});

/** Bem maior que os buffers de socket do loopback: com o cliente parado, a resposta não sai toda do processo. */
const BIG = 32 * 1024 * 1024;
const tls = (file: string) => readFileSync(new URL(`../fixtures/tls/${file}`, import.meta.url));

// O `/b/gate` avisa quando começou e só termina quando o teste manda.
let gateStarted: () => void = () => {};
let openGate: () => void = () => {};
@Router('/b')
class Buffered {
  @Get('/big') big(ctx: Context) {
    ctx.send(Buffer.alloc(BIG, 'a'));
  }
  @Get('/small') small() {
    return { ok: true };
  }
  @Get('/gate') async gate() {
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    gateStarted();
    await gate;
    return { ok: true };
  }
  @Get('/sse') events(ctx: Context) {
    ctx.sse().send({ data: 'x'.repeat(BIG) });
  }
}

describe('B-16 · close() com resposta encerrada e ainda não lida', () => {
  // Keep-alive longo: quem fecha as conexões aqui é o shutdown.
  const bufferedApp = () => createApp({ logger: false, shutdown: false, timeouts: { keepAliveTimeout: 60_000 } }).mount(Buffered);
  const portOf = (server: { address(): unknown }) => (server.address() as AddressInfo).port;

  /** Requisição que para nos headers: o corpo só anda quando alguém chama `received()`. */
  async function paused(port: number, path: string, agent: http.Agent) {
    const secure = agent instanceof https.Agent;
    const options = { host: '127.0.0.1', port, path, agent, ...(secure ? { ca: tls('default.crt'), servername: 'localhost' } : {}) };
    const req = (secure ? https : http).get(options);
    req.on('error', () => {});
    const [res] = (await once(req, 'response')) as [http.IncomingMessage];
    res.on('error', () => {});
    return res;
  }

  /** Lê até o fim ou até o corte. */
  function received(res: http.IncomingMessage): Promise<{ bytes: number; complete: boolean }> {
    return new Promise((resolve) => {
      let bytes = 0;
      res.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
      });
      res.once('close', () => resolve({ bytes, complete: res.complete }));
    });
  }
  const whole = { bytes: BIG, complete: true };

  it('HTTPS: a resposta chega inteira', async () => {
    const app = bufferedApp();
    const agent = new https.Agent({ keepAlive: true });
    try {
      const server = await app.listen({ port: 0, tls: { key: tls('default.key'), cert: tls('default.crt') } });
      const res = await paused(portOf(server), '/b/big', agent);
      const closed = app.close(60_000);
      assert.deepEqual(await received(res), whole);
      await closed;
    } finally {
      agent.destroy();
      await app.close(0);
    }
  });

  it('outra resposta que termina durante o fechamento não corta a que ainda está sendo lida', async () => {
    const app = bufferedApp();
    let gateDone: () => void = () => {};
    const gateClosed = new Promise<void>((resolve) => {
      gateDone = resolve;
    });
    app.onResponse((ctx) => {
      if (ctx.path === '/b/gate') gateDone();
    });
    const agent = new http.Agent({ keepAlive: true });
    try {
      const port = portOf(await app.listen(0));
      const big = await paused(port, '/b/big', agent);
      const started = new Promise<void>((resolve) => {
        gateStarted = resolve;
      });
      const gate = paused(port, '/b/gate', agent).then(received);
      await started;

      const closed = app.close(60_000);
      openGate();
      assert.equal((await gate).complete, true);
      await gateClosed; // o servidor já tratou o fim da outra resposta
      assert.deepEqual(await received(big), whole);
      await closed;
    } finally {
      agent.destroy();
      await app.close(0);
    }
  });

  it('a keep-alive ociosa fecha sem esperar pela conexão que ainda está enviando', async () => {
    const app = bufferedApp();
    const agent = new http.Agent({ keepAlive: true });
    let idle: ReturnType<typeof connect> | undefined;
    try {
      const port = portOf(await app.listen(0));
      idle = connect(port, '127.0.0.1');
      idle.on('error', () => {});
      idle.write('GET /b/small HTTP/1.1\r\nHost: localhost\r\n\r\n');
      await once(idle, 'data');
      const idleClosed = once(idle, 'close');
      const big = await paused(port, '/b/big', agent);

      const closed = app.close(60_000);
      await idleClosed; // com o download ainda parado
      assert.deepEqual(await received(big), whole);
      await closed;
    } finally {
      idle?.destroy();
      agent.destroy();
      await app.close(0);
    }
  });

  it('cliente que nunca lê é cortado só no prazo', async () => {
    const graceMs = 500;
    const app = bufferedApp();
    const agent = new http.Agent({ keepAlive: true });
    try {
      const res = await paused(portOf(await app.listen(0)), '/b/big', agent);
      const from = performance.now();
      await app.close(graceMs);
      // Folga para a granularidade dos timers.
      assert.ok(performance.now() - from >= graceMs - 50, 'não corta antes do prazo');
      assert.equal((await received(res)).complete, false);
    } finally {
      agent.destroy();
      await app.close(0);
    }
  });

  it('SSE com cliente parado não espera o prazo, ao contrário da resposta já encerrada', async () => {
    const app = bufferedApp();
    const agent = new http.Agent({ keepAlive: true });
    try {
      const port = portOf(await app.listen(0));
      await paused(port, '/b/sse', agent); // nunca é lida
      const big = await paused(port, '/b/big', agent);

      // Se o SSE fosse esperado, o `close()` só terminaria no prazo, além do limite do teste.
      const closed = app.close(60_000);
      assert.deepEqual(await received(big), whole);
      await closed;
    } finally {
      agent.destroy();
      await app.close(0);
    }
  });
});
