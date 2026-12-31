import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  type AppOptions,
  type Context,
  contracts,
  createApp,
  csrf,
  Post,
  Router,
  type RouteSchemas,
  Type,
  urlencoded,
  type UrlencodedOptions,
} from 'flowingts';
import { z } from 'zod';

const FORM = 'application/x-www-form-urlencoded';

const typed = {
  body: Type.Object(
    {
      n: Type.Integer(),
      ok: Type.Boolean(),
      tags: Type.Array(Type.String()),
      nome: Type.String(),
      pagina: Type.Integer({ default: 1 }),
    },
    { additionalProperties: false },
  ),
} satisfies RouteSchemas;

@Router('/')
class Routes {
  @Post('/raw') raw(ctx: Context) {
    return { body: ctx.body ?? null, files: ctx.files('x' as never).length };
  }
  @Post('/shape') shape(ctx: Context) {
    const body = ctx.body as Record<string, unknown>;
    return { keys: Object.keys(body), proto: Object.getPrototypeOf(body) === null };
  }
  @Post('/size') size(ctx: Context) {
    return { size: (ctx.body as { a: string[] }).a.length };
  }
  @Post('/typed', typed) typed(ctx: Context<typeof typed>) {
    return ctx.body;
  }
}

function app(options: UrlencodedOptions = {}, appOptions: AppOptions = {}) {
  return createApp({ logger: false, shutdown: false, parsers: { [FORM]: urlencoded(options) }, ...appOptions }).mount(Routes);
}

type App = Pick<ReturnType<typeof app>, 'inject'>;

const post = (a: App, body: string | Buffer, url = '/raw', headers: Record<string, string> = {}) =>
  a.inject({ method: 'POST', url, headers: { 'content-type': FORM, ...headers }, body });

const bodyOf = async (body: string | Buffer, headers?: Record<string, string>) => {
  const r = await post(app(), body, '/raw', headers);
  assert.equal(r.status, 200);
  return r.json<{ body: unknown }>().body;
};

const codeOf = (r: { json<T>(): T }) => r.json<{ code: string }>().code;

describe('F-52 · urlencoded(): comportamento', () => {
  it('decodifica + e percent-encoding', async () => {
    assert.deepEqual(await bodyOf('nome=Ana+Maria&email=ana%40x.org'), { nome: 'Ana Maria', email: 'ana@x.org' });
  });

  it('chave repetida vira array, na ordem de chegada', async () => {
    assert.deepEqual(await bodyOf('a=1&a=2&b=x&a=3'), { a: ['1', '2', '3'], b: 'x' });
  });

  it('valor vazio e chave sem =', async () => {
    assert.deepEqual(await bodyOf('a=&b'), { a: '', b: '' });
  });

  it('um ? no início do corpo faz parte do nome do campo', async () => {
    assert.deepEqual(await bodyOf('?a=1'), { '?a': '1' });
    assert.deepEqual(await bodyOf('?&b'), { '?': '', b: '' });
  });

  it('sem sintaxe aninhada', async () => {
    assert.deepEqual(await bodyOf('a[b]=1'), { 'a[b]': '1' });
  });

  it('o objeto não tem protótipo, e toString é uma chave comum', async () => {
    const r = await post(app(), 'toString=a', '/shape');
    assert.deepEqual(r.json(), { keys: ['toString'], proto: true });
    assert.deepEqual(await bodyOf('toString=a'), { toString: 'a' });
  });

  it('__proto__, constructor e prototype são descartadas, com protoPoisoning error e remove', async () => {
    for (const protoPoisoning of ['error', 'remove'] as const) {
      const r = await post(app({}, { protoPoisoning }), '__proto__=1&constructor=2&prototype=3&ok=4&__pro%74o__=5');
      assert.equal(r.status, 200);
      assert.deepEqual(r.json<{ body: unknown }>().body, { ok: '4' });
    }
    assert.equal(({} as Record<string, unknown>)['ok'], undefined);
  });

  it('corpo vazio vira {}', async () => {
    assert.deepEqual(await bodyOf(''), {});
  });

  it('% malformado e UTF-8 inválido não lançam (regra do URLSearchParams)', async () => {
    assert.deepEqual(await bodyOf('a=%zz&b=%'), { a: '%zz', b: '%' });
    assert.deepEqual(await bodyOf(Buffer.from([0x61, 0x3d, 0xff])), { a: '�' });
  });

  it('charset ausente, utf-8 ou us-ascii, com qualquer caixa e aspas', async () => {
    for (const type of [FORM, `${FORM}; charset=UTF-8`, `${FORM};charset="us-ascii"`, `${FORM}; CharSet=Utf-8; x=y`]) {
      assert.deepEqual(await bodyOf('a=1', { 'content-type': type }), { a: '1' }, type);
    }
  });

  it('outro charset: 415 UNSUPPORTED_CHARSET, mesmo com corpo vazio', async () => {
    for (const body of ['a=1', '']) {
      for (const charset of ['iso-8859-1', '"windows-1252"', '']) {
        const r = await post(app(), body, '/raw', { 'content-type': `${FORM}; charset=${charset}` });
        assert.equal(r.status, 415, charset);
        assert.equal(codeOf(r), 'UNSUPPORTED_CHARSET');
      }
    }
  });

  it('tipo não registrado não é lido, e o app sem o parser não muda', async () => {
    const other = await post(app(), 'a=1', '/raw', { 'content-type': 'text/plain' });
    assert.deepEqual(other.json(), { body: null, files: 0 });
    const without = createApp({ logger: false, shutdown: false }).mount(Routes);
    assert.deepEqual((await post(without, 'a=1')).json(), { body: null, files: 0 });
  });

  it('ctx.files() continua vazio', async () => {
    assert.equal((await post(app(), 'x=1')).json<{ files: number }>().files, 0);
  });
});

describe('F-52 · urlencoded(): limites e erros', () => {
  it('corpo acima do bodyLimit: 413 PAYLOAD_TOO_LARGE', async () => {
    const r = await post(app({}, { bodyLimit: 8 }), `a=${'x'.repeat(50)}`);
    assert.equal(r.status, 413);
    assert.equal(codeOf(r), 'PAYLOAD_TOO_LARGE');
  });

  it('maxFields: no limite passa, um acima responde 413 TOO_MANY_FIELDS', async () => {
    const a = app({ maxFields: 3 });
    assert.equal((await post(a, 'a=1&a=2&b=3')).status, 200);
    assert.equal((await post(a, '&&a=1&&b=2&&c=3&&')).status, 200, 'segmentos vazios não contam');
    const r = await post(a, 'a=1&a=2&b=3&c=4');
    assert.equal(r.status, 413);
    assert.equal(codeOf(r), 'TOO_MANY_FIELDS');
  });

  it('o padrão é 1000 campos', async () => {
    assert.equal((await post(app(), 'a=1&'.repeat(1000))).status, 200);
    assert.equal((await post(app(), 'a=1&'.repeat(1001))).status, 413);
  });

  it('maxFields inválido falha na criação', () => {
    for (const maxFields of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => urlencoded({ maxFields }), /\[flowing\] urlencoded\(\): maxFields must be a positive integer/);
    }
  });

  it('o parser embrulhado pelo app mantém o status; o erro de um parser do usuário continua 400', async () => {
    const native = urlencoded({ maxFields: 1 });
    const wrapped = app({}, { parsers: { [FORM]: (raw, ctx) => native(raw, ctx) } });
    assert.equal((await post(wrapped, 'a=1&b=2')).status, 413);
    const own = app(
      {},
      {
        parsers: {
          [FORM]: (_raw, ctx) => ctx.throw(413, 'x', 'TOO_MANY_FIELDS'),
        },
      },
    );
    const r = await post(own, 'a=1');
    assert.equal(r.status, 400);
    assert.equal(codeOf(r), 'INVALID_BODY');
  });

  it('chave repetida perto do bodyLimit tem custo linear', async () => {
    const r = await post(app({ maxFields: 1_000_000 }), 'a&'.repeat(500_000), '/size');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json(), { size: 500_000 });
  });
});

describe('F-52 · validação do formulário', () => {
  it('TypeBox com coerção: inteiro, booleano, array de um item e default', async () => {
    const r = await post(app(), 'n=30&ok=true&tags=a&nome=Ana', '/typed');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json(), { n: 30, ok: true, tags: ['a'], nome: 'Ana', pagina: 1 });
  });

  it('limites da coerção: on, número vazio, repetida em string e campo extra são recusados', async () => {
    const valid = 'n=1&ok=true&tags=a&nome=Ana';
    for (const body of ['n=1&ok=on&tags=a&nome=Ana', 'n=&ok=true&tags=a&nome=Ana', `${valid}&nome=Bia`, `${valid}&extra=1`]) {
      const r = await post(app(), body, '/typed');
      assert.equal(r.status, 400, body);
      assert.equal(codeOf(r), 'VALIDATION_ERROR');
    }
  });

  it('o body JSON do mesmo app continua estrito', async () => {
    const r = await app().inject({ method: 'POST', url: '/typed', body: { n: '30', ok: true, tags: ['a'], nome: 'Ana' } });
    assert.equal(r.status, 400);
    assert.equal(codeOf(r), 'VALIDATION_ERROR');
  });

  it('contracts.standard(): o Zod converte com z.coerce', async () => {
    const zod = {
      body: z.object({ n: z.coerce.number(), tags: z.union([z.string().transform((t) => [t]), z.array(z.string())]) }),
    } satisfies RouteSchemas;
    @Router('/')
    class Zodded {
      @Post('/', zod) create(ctx: Context<typeof zod>) {
        return ctx.body;
      }
    }
    const a = createApp({ logger: false, shutdown: false, contracts: contracts.standard(), parsers: { [FORM]: urlencoded() } }).mount(
      Zodded,
    );
    assert.deepEqual((await post(a, 'n=30&tags=a', '/')).json(), { n: 30, tags: ['a'] });
    assert.equal((await post(a, 'n=x&tags=a', '/')).status, 400);
  });

  it('rota com files recebendo urlencoded: 415', async () => {
    @Router('/')
    class Upload {
      @Post('/', { files: { pdf: {} } }) up() {
        return {};
      }
    }
    const a = createApp({ logger: false, shutdown: false, parsers: { [FORM]: urlencoded() } }).mount(Upload);
    const r = await post(a, 'a=1', '/');
    assert.equal(r.status, 415);
    assert.equal(codeOf(r), 'UNSUPPORTED_MEDIA_TYPE');
  });
});

describe('F-52 · csrf()', () => {
  const cross = { 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' };

  it('recusa o formulário de outro site e aceita o da mesma origem', async () => {
    const a = app();
    const protegido = createApp({ logger: false, shutdown: false, parsers: { [FORM]: urlencoded() } });
    protegido.use(csrf()).mount(Routes);
    assert.equal((await post(protegido, 'a=1', '/raw', cross)).status, 403);
    assert.equal((await post(protegido, 'a=1', '/raw', { 'sec-fetch-site': 'same-origin' })).status, 200);
    // Sem o csrf(), o formulário externo passa: por isso os guias avisam.
    assert.equal((await post(a, 'a=1', '/raw', cross)).status, 200);
  });

  it('token: true recusa o <form> puro, sem o header', async () => {
    const a = createApp({ logger: false, shutdown: false, parsers: { [FORM]: urlencoded() } });
    a.use(csrf({ token: true })).mount(Routes);
    const r = await post(a, 'a=1', '/raw', { 'sec-fetch-site': 'same-origin' });
    assert.equal(r.status, 403);
    assert.equal(codeOf(r), 'CSRF_TOKEN');
  });

  it('em beforeBody(), recusa antes de ler o corpo', async () => {
    let body: unknown = 'não observado';
    const a = createApp({ logger: false, shutdown: false, parsers: { [FORM]: urlencoded() } });
    a.beforeBody({ middlewares: [csrf()] });
    a.onError((_err, ctx) => {
      body = ctx.body;
    });
    a.mount(Routes);
    assert.equal((await post(a, 'a=1', '/raw', cross)).status, 403);
    assert.equal(body, undefined);
  });
});
