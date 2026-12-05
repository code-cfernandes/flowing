---

description: "O equivalente de cada peça do Express no FlowingTS e como migrar aos poucos, sem reescrever tudo."

---

# Vindo do Express

<Aprenda>O equivalente de cada peça do Express no FlowingTS e como migrar aos poucos, sem reescrever tudo.</Aprenda>

Um guia rápido para quem tem uma API em Express e quer experimentar o FlowingTS sem reescrever tudo de uma vez.

## O que muda

| No Express                                       | No FlowingTS                                                                             |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `express.Router()` e `router.get(path, handler)` | Uma classe com `@Router('/prefixo')` e `@Get(path)`, registrada com `app.mount()`        |
| `(req, res, next)`                               | `(ctx, next)`; o handler devolve o corpo da resposta ou usa `ctx.json()`                 |
| `req.params`, `req.query`, `req.body`            | `ctx.params`, `ctx.query`, `ctx.body`, já validados e tipados pelo contrato da rota      |
| `express.json()`                                 | Já vem ligado, com limite de tamanho (`bodyLimit`) e proteção contra prototype pollution |
| `express.urlencoded()`                           | `parsers` com um parser de formulário ([exemplo](#formularios-urlencoded))               |
| `helmet`                                         | Headers de segurança ligados por padrão (`securityHeaders`)                              |
| `cors`                                           | O middleware `cors({ origin })` ([diferenças](#diferencas-de-comportamento))             |
| `express-rate-limit`                             | O middleware `rateLimit({ max, windowMs })`                                              |
| `morgan`                                         | `createApp({ logRequests: true })`, com request id em cada log                           |
| `multer`                                         | `files` no contrato da rota, com `ctx.file()` (veja [Upload de arquivos](./uploads))     |
| `express.static`                                 | `app.static('/prefixo', pasta)`                                                          |
| Middleware de erro `(err, req, res, next)`       | `app.onError()`; as respostas de erro saem em Problem Details                            |
| `swagger-jsdoc` e `swagger-ui-express`           | `app.openapi({ docs: true })`, gerado dos contratos das rotas                            |
| Healthcheck e shutdown escritos à mão            | `app.health()` e shutdown gracioso ligado por padrão                                     |

## Projeto em CommonJS

Não é preciso converter o backend para ESM. A partir do Node.js 22.12, um projeto CommonJS carrega o FlowingTS com `require()`, e o TypeScript compilando para CommonJS emite os decorators normalmente:

```jsonc
// tsconfig.json de um backend CommonJS (package.json sem "type": "module")
{
  "compilerOptions": {
    "target": "es2022",
    "module": "nodenext",
    "moduleResolution": "nodenext",
    "strict": true
  }
}
```

O código continua com `import { createApp, Get, Router } from 'flowingts'`; o TypeScript o transforma em `require()`. Requer o FlowingTS 0.16.1 ou mais recente e o Node.js 22.12 ou mais recente.

## Schemas em Zod

Se os schemas já estão em Zod, por exemplo num pacote compartilhado com o site e o app, use o motor `contracts.standard()`: os mesmos schemas viram o contrato das rotas, com os tipos e a validação do próprio Zod.

```ts
import { z } from 'zod';
import { type Context, contracts, createApp, Post, Router, type RouteSchemas } from 'flowingts';
import { Membro } from '@igreja/shared'; // um z.object(...) que já existe

const app = createApp({
  contracts: contracts.standard({ toJSONSchema: (schema) => z.toJSONSchema(schema as z.ZodType) }),
});

const criar = { body: Membro, response: { 201: z.object({ ok: z.boolean() }) } } satisfies RouteSchemas;

@Router('/membros')
class MembroRoutes {
  @Post('/', criar)
  criar(ctx: Context<typeof criar>) {
    return { ok: true }; // ctx.body tem o tipo de z.infer<typeof Membro>
  }
}
```

`.transform()`, `.refine()` (inclusive assíncrono) e `.default()` funcionam, porque quem valida é o próprio Zod. Nos params e na query, use `z.coerce.number()`. Os detalhes estão em [Schemas](./schemas#zod-valibot-e-arktype-o-motor-dos-contratos).

O motor é um por app: com `contracts.standard()`, todas as rotas usam Standard Schema. Para manter o motor nativo (TypeBox) e reaproveitar só alguns schemas Zod, converta-os para JSON Schema:

```ts
const fromZod = <T>(schema: z.ZodType<T>) => Type.Unsafe<T>(z.toJSONSchema(schema, { target: 'draft-7' }));
const criar = { body: fromZod(Membro), response: { 201: Type.Object({ ok: Type.Boolean() }) } } satisfies RouteSchemas;
```

Nesse caso, só o que o JSON Schema expressa é convertido: `.transform()` e `.refine()` ficam de fora e precisam continuar no handler.

## Middlewares do Express (multer e outros)

O upload já é nativo: com `files` no contrato, o arquivo e os campos do formulário são validados antes do handler e tipados ([Upload de arquivos](./uploads)). Para manter o `multer` de um projeto que já existe, ou qualquer outro middleware do Express, use um adaptador.

Um middleware do Express que só lê a requisição e escreve nela pode rodar dentro do FlowingTS com um adaptador. É o caso do `multer`, para upload de arquivos:

```ts
import multer from 'multer';
import type { Middleware } from 'flowingts';

/** Roda um middleware do Express (req, res, next) como middleware do FlowingTS. */
const express =
  (mw: (req: unknown, res: unknown, next: (err?: unknown) => void) => void): Middleware =>
  (ctx, next) =>
    new Promise<void>((ok, fail) => mw(ctx.req, ctx.res, (err) => (err ? fail(err) : ok()))).then(next);

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.mount(DocumentoRoutes, { middlewares: [express(upload.single('pdf'))] });
// No handler: o arquivo em (ctx.req as any).file e os campos do formulário em (ctx.req as any).body.
```

- Numa rota sem `files`, o corpo `multipart/form-data` não é lido pelo FlowingTS, então chega intacto ao `multer`.
- Os campos do formulário não têm a validação nem os tipos do contrato da rota; valide-os no handler.
- O limite de tamanho do arquivo é o do `multer` (`limits.fileSize`), e não o `bodyLimit`.
- Middlewares que dependem de recursos próprios do Express (`req.app`, `res.render`, `res.locals`) não funcionam assim.

## Diferenças de comportamento {#diferencas-de-comportamento}

Alguns padrões do FlowingTS são mais restritivos que os do Express, de propósito.

### CORS com credenciais

`cors({ origin: '*', credentials: true })` lança na criação. O navegador recusa `Access-Control-Allow-Origin: *` junto de credenciais, e o `cors` do Express só "funciona" refletindo a origem (`origin: true`). Liste as origens:

```ts
cors({ origin: ['https://app.exemplo.com', /^https:\/\/preview-\d+\.exemplo\.dev$/], credentials: true });
```

`origin: () => true` reflete qualquer origem com credenciais, o equivalente ao `origin: true` do Express. Não é recomendado: qualquer site passa a fazer requisições autenticadas em nome do usuário.

### Arquivos estáticos com pasta inexistente

O `express.static` sobe com uma pasta que não existe e responde 404. O `app.static()` confere a pasta no registro e lança (`static root "..." does not exist`). Crie a pasta antes ou registre só se ela existir:

```ts
import { existsSync, mkdirSync } from 'node:fs';

mkdirSync('./uploads', { recursive: true });
app.static('/uploads', './uploads');

if (existsSync('./dist')) app.static('/', './dist');
```

### Headers de segurança em páginas HTML

O padrão (`default-src 'none'`) é para API: numa página, bloqueia CSS, JS e imagens. Para um app que serve HTML, use `securityHeaders: 'web'` (CSP `default-src 'self'`). Para misturar API e páginas, mantenha o padrão e troque a CSP num middleware do grupo das páginas:

```ts
const paginas: Middleware = (ctx, next) => {
  ctx.header('Content-Security-Policy', "default-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'");
  return next();
};

app.mount(ApiRoutes).group({ middlewares: [paginas] }, (g) => g.mount(PaginaRoutes));
```

CDN externo e scripts ou estilos inline pedem uma `contentSecurityPolicy` própria. Veja [Segurança](./seguranca).

### Formulários urlencoded {#formularios-urlencoded}

O FlowingTS só lê JSON por padrão; o `express.urlencoded()` não tem equivalente ligado. Registre um parser em `parsers` (o corpo continua limitado pelo `bodyLimit`, com 413 acima dele). O parser abaixo mantém as chaves repetidas e descarta `__proto__`, `constructor` e `prototype`; há um exemplo executável em `examples/form-urlencoded/`.

```ts
const PERIGOSAS = new Set(['__proto__', 'constructor', 'prototype']);

/** Lê `application/x-www-form-urlencoded`: chaves repetidas viram array (`a=1&a=2` → `{ a: ['1', '2'] }`). */
export function urlencoded(raw: Buffer): Record<string, string | string[]> {
  const out = Object.create(null) as Record<string, string | string[]>;
  for (const [chave, valor] of new URLSearchParams(raw.toString('utf8'))) {
    if (PERIGOSAS.has(chave)) continue;
    const atual = out[chave];
    out[chave] = atual === undefined ? valor : Array.isArray(atual) ? [...atual, valor] : [atual, valor];
  }
  return out;
}

createApp({ parsers: { 'application/x-www-form-urlencoded': urlencoded } });
```

::: warning Formulários e CSRF
O navegador envia formulários de outro site sem preflight. Com sessão por cookie, use o `csrf()` (veja [Segurança](./seguranca)).
:::

Um parser nativo, opt-in, está registrado como a spec F-52; até lá, use o exemplo. Para chaves aninhadas (`a[b]=1`), use o `qs`.

## Como experimentar sem arriscar a produção

1. Crie um backend novo, ao lado do atual, usando o mesmo banco e os mesmos pacotes compartilhados.
2. Migre poucas rotas primeiro (healthcheck, login, leituras) e publique-as num prefixo separado, como `/api-beta`.
3. Rode os mesmos testes contra as duas APIs e compare latência, memória, as mensagens de erro e quanto código de validação e de documentação deixou de ser escrito.
4. Só depois decida o que migrar.
