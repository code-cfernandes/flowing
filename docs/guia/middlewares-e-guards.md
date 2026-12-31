---

description: "Middlewares no modelo do Koa e guards que liberam ou negam a requisição antes do handler."

---

# Middlewares e guards

Middlewares seguem o modelo do Koa: `(ctx, next) => Promise<void>`.

```ts
app.use(async (ctx, next) => {
  const started = Date.now();
  await next();
  ctx.log.debug({ ms: Date.now() - started }, 'done');
});
```

Por classe ou por método, use `@Middlewares` e `@Guards`; para um grupo inteiro ou uma rota manual, use as opções `middlewares` e `guards`, com os mesmos nomes em todos os níveis. Um guard retorna `true` para seguir, `false` para responder 403, ou lança um `HttpError` (por exemplo, `unauthorized()` para 401).

```ts
declare module 'flowingts' {
  interface ContextState {
    user?: { id: string; role: 'admin' | 'user' };
  } // ctx.state tipado
}

const authenticate: Middleware = async (ctx, next) => {
  ctx.state.user = await verifyToken(ctx.get('authorization'));
  await next();
};
const isAdmin: Guard = (ctx) => ctx.state.user?.role === 'admin';

@Middlewares(authenticate)
@Router('/admin')
class AdminRoutes {
  @Guards(isAdmin)
  @Delete('/users/:id')
  remove() {}
}
```

**Ordem de execução:**

```
beforeBody (middlewares → guards) → leitura do body
        → globais → group.middlewares → mount.middlewares → @Middlewares (classe → método) → rota manual.middlewares
        → group.guards → mount.guards → @Guards (classe → método) → rota manual.guards
        → validação → handler
```

**Ordem dos decorators no código.** `@Router`, `@Get`/`@Post`/…, `@Schema`, `@Middlewares` e `@Guards` só registram metadata, então a posição entre eles não muda o comportamento; a única regra é que vários `@Middlewares` (ou `@Guards`) executam na ordem em que aparecem, de cima para baixo. Já decorators que **envolvem** o método, como `@timer()`, medem tudo o que estiver abaixo deles.

Os guards rodam **antes** da validação: quem não tem acesso recebe 401/403, e não um 400 que revelaria o formato esperado.

## Antes do body: `beforeBody`

Os middlewares de `app.use()` recebem o body já lido. Para recusar **antes** de receber e parsear o corpo (rate limit, credencial), registre em `app.beforeBody()`:

```ts
app
  .beforeBody({
    middlewares: [cors({ origin }), rateLimit({ max: 100 })],
    guards: [bearerAuth({ verify })],
  })
  .use(audit) // continua recebendo ctx.body já lido
  .mount(UserRoutes);
```

- **Ordem:** numa chamada, `middlewares` e depois `guards`; entre chamadas, a ordem de registro. Tudo roda antes de qualquer `app.use()`, qualquer que seja a posição na cadeia de configuração.
- **`next()`:** inclui a leitura do body, os globais e a rota; um 400 de JSON inválido ou um 413 passa por esses middlewares. Ele precisa ser esperado ou devolvido. Sem `next()` e sem resposta, a requisição recebe 404.
- **`ctx.body`** é `undefined` e nenhum byte do corpo foi consumido pelo framework.
- **Mova, não duplique:** um `rateLimit()` ou `cors()` que passa para `beforeBody` sai do `app.use()`, senão a requisição é contada duas vezes.
- **CORS com guard nesta etapa:** o `cors()` precisa estar em `beforeBody` junto. Se ficar em `app.use()`, o guard recusa o preflight antes de o `cors()` rodar, e o navegador bloqueia a chamada.
- **Recusa com o corpo a caminho:** se a etapa lança um erro e o corpo declarado ainda não chegou, a resposta leva `Connection: close` (como o 413), em vez de prender a conexão até o fim do envio. Corpos pequenos, que já chegaram, mantêm o keep-alive. Um middleware que responde diretamente (`ctx.status(429).json(...)`) define o header, se quiser. Com `Expect: 100-continue`, o Node convida o cliente a enviar o corpo antes de chamar o app.
- **Não leia `ctx.req` aqui** (assinatura de webhook sobre o corpo cru, por exemplo): o framework ainda espera ler o corpo.

**Ainda não há rota.** A etapa roda antes do roteamento: `ctx.route` e `ctx.params` não existem, e um guard aqui vale para **todas** as rotas, inclusive login e documentação (healthchecks não passam). Para exceções, liste os paths **públicos**, o que falha fechado:

```ts
const PUBLICOS = new Set(['/login']);
const auth = bearerAuth({ verify });
app.beforeBody({ guards: [(ctx) => PUBLICOS.has(ctx.path) || auth(ctx)] });
```

O contrário (proteger só o que começa com `/admin`) pode divergir da normalização do roteador e falhar aberto. Os guards de rota continuam sendo a autorização definitiva; `beforeBody` é o filtro barato na entrada.
