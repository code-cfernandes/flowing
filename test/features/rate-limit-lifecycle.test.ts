import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import {
  type Context,
  createApp,
  type FlowingApp,
  Get,
  MemoryRateLimitStore,
  Middlewares,
  type RateLimitStore,
  Router,
  rateLimit,
  silentLogger,
} from 'flowingts';

@Router('/p')
class Plain {
  @Get('/') hello(_ctx: Context) {
    return { ok: true };
  }
  @Get('/other') other() {
    return { ok: true };
  }
}

const quiet = () => createApp({ logger: silentLogger });

/** Store que só conta as chamadas, para os testes de ligação. */
function spyStore() {
  const calls = { close: 0 };
  const store: RateLimitStore = {
    hit: () => ({ count: 1, resetAt: Date.now() + 1000 }),
    close: () => {
      calls.close++;
    },
  };
  return { store, calls };
}

let created: unknown[] = [];
let cleared: unknown[] = [];

beforeEach(() => {
  created = [];
  cleared = [];
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  mock.method(globalThis, 'setInterval', (...args: Parameters<typeof setInterval>) => {
    const timer = realSet(...args);
    created.push(timer);
    return timer;
  });
  mock.method(globalThis, 'clearInterval', (timer: Parameters<typeof clearInterval>[0]) => {
    cleared.push(timer);
    realClear(timer);
  });
});

afterEach(() => mock.restoreAll());

const assertAllCleared = () => {
  for (const timer of created) assert.ok(cleared.includes(timer), 'setInterval sem clearInterval');
};

describe('S-13 · timer do MemoryRateLimitStore', () => {
  it('store sem nenhum hit() não cria timer, e close() não lança', () => {
    const store = new MemoryRateLimitStore();
    rateLimit({ max: 1 });
    store.close();
    store.close();
    assert.equal(created.length, 0);
  });

  for (const [label, store] of [
    ['padrão', undefined],
    ['passado pelo usuário', new MemoryRateLimitStore()],
  ] as const) {
    it(`app.close() encerra o timer do store ${label}`, async () => {
      const app = quiet()
        .use(rateLimit({ max: 5, ...(store ? { store } : {}) }))
        .mount(Plain);
      await app.inject('/p');
      await app.inject('/p');
      assert.equal(created.length, 1);
      await app.close();
      assertAllCleared();
    });
  }

  it('a limpeza remove só as entradas expiradas', () => {
    mock.timers.enable({ apis: ['setInterval', 'Date'] });
    const store = new MemoryRateLimitStore(100);
    store.hit('curta', 50);
    store.hit('longa', 10_000);
    mock.timers.tick(100);
    assert.equal(store.hit('longa', 10_000).count, 2);
    assert.equal(store.hit('curta', 50).count, 1);
    store.close();
    mock.timers.reset();
  });

  it('listen → close → listen → close mantém os contadores e encerra o timer nas duas vezes', async () => {
    const app = quiet()
      .use(rateLimit({ max: 2 }))
      .mount(Plain);
    await app.listen(0);
    assert.equal((await app.inject('/p')).status, 200);
    await app.close();
    assert.equal(cleared.length, 1);
    await app.listen(0);
    assert.equal((await app.inject('/p')).status, 200);
    assert.equal((await app.inject('/p')).status, 429);
    await app.close();
    assert.equal(created.length, 2);
    assertAllCleared();
  });

  it('dois apps com a mesma classe @Middlewares: fechar um não afeta o limite do outro', async () => {
    @Router('/s')
    @Middlewares(rateLimit({ max: 2 }))
    class Shared {
      @Get('/') hello() {
        return {};
      }
    }
    const a = quiet().mount(Shared);
    const b = quiet().mount(Shared);
    assert.equal((await a.inject('/s')).status, 200);
    assert.equal((await b.inject('/s')).status, 200);
    await a.close();
    assert.equal((await b.inject('/s')).status, 429);
    await b.close();
    assertAllCleared();
  });
});

describe('S-13 · ligação com o app', () => {
  const paths: [string, (app: FlowingApp, store: RateLimitStore) => unknown][] = [
    ['use', (app, store) => app.use(rateLimit({ max: 9, store }))],
    ['group', (app, store) => app.group({ middlewares: [rateLimit({ max: 9, store })] }, (g) => g.mount(Plain))],
    ['mount', (app, store) => app.mount(Plain, { middlewares: [rateLimit({ max: 9, store })] })],
    [
      '@Middlewares',
      (app, store) => {
        @Router('/d')
        class Decorated {
          @Get('/') @Middlewares(rateLimit({ max: 9, store })) hello() {
            return {};
          }
        }
        app.mount(Decorated);
      },
    ],
    [
      'rota manual',
      (app, store) => app.mount(Plain, { only: () => [] }).get('/manual', (r) => r.hello, { middlewares: [rateLimit({ max: 9, store })] }),
    ],
    ['static', (app, store) => app.group({ middlewares: [rateLimit({ max: 9, store })] }, (g) => g.static('/assets', import.meta.dirname))],
    ['health', (app, store) => app.health({ middlewares: [rateLimit({ max: 9, store })] })],
    ['openapi', (app, store) => app.openapi({ middlewares: [rateLimit({ max: 9, store })] })],
  ];

  for (const [name, register] of paths) {
    it(`${name}: o app fecha o store`, async () => {
      const { store, calls } = spyStore();
      const app = quiet();
      register(app, store);
      await app.close();
      assert.equal(calls.close, 1);
    });
  }

  it('o mesmo store em vários rateLimit() e rotas recebe um só close() por ciclo', async () => {
    const { store, calls } = spyStore();
    const app = quiet()
      .use(rateLimit({ max: 9, store }))
      .mount(Plain, { middlewares: [rateLimit({ max: 9, store })] });
    await app.close();
    assert.equal(calls.close, 1);
    await app.listen(0);
    await app.close();
    assert.equal(calls.close, 2);
  });

  it('group() que falha não liga o store ao app', async () => {
    const { store, calls } = spyStore();
    const app = quiet();
    assert.throws(() =>
      app.group({ middlewares: [rateLimit({ max: 9, store })] }, (g) => {
        g.mount(Plain);
        throw new Error('falhou');
      }),
    );
    await app.close();
    assert.equal(calls.close, 0);
  });

  it('close() assíncrono é esperado; se rejeitar, os outros hooks rodam e o app.close() rejeita', async () => {
    const order: string[] = [];
    const slow: RateLimitStore = {
      hit: () => ({ count: 1, resetAt: 0 }),
      close: async () => {
        await new Promise((r) => setTimeout(r, 10));
        order.push('store');
        throw new Error('falhou');
      },
    };
    const app = quiet()
      .onClose(() => {
        order.push('antes');
      })
      .use(rateLimit({ max: 9, store: slow }))
      .onClose(() => {
        order.push('depois');
      });
    await assert.rejects(app.close(), AggregateError);
    assert.deepEqual(order, ['antes', 'store', 'depois']);
  });

  it('o close() do store é chamado com o próprio store como this', async () => {
    class Own implements RateLimitStore {
      closed = false;
      hit() {
        return { count: 1, resetAt: 0 };
      }
      close() {
        this.closed = true;
      }
    }
    const store = new Own();
    const app = quiet().use(rateLimit({ max: 9, store }));
    await app.close();
    assert.equal(store.closed, true);
  });

  it('um store só com hit() funciona como antes', async () => {
    const store: RateLimitStore = { hit: () => ({ count: 2, resetAt: Date.now() + 1000 }) };
    const app = quiet()
      .use(rateLimit({ max: 1, store }))
      .mount(Plain);
    assert.equal((await app.inject('/p')).status, 429);
    await app.close();
  });
});
