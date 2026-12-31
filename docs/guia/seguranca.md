---

description: "Proteções ligadas por padrão, as opcionais (CORS, CSRF, rate limit, autenticação) e o mTLS com certificado de cliente."

---

# Segurança

Ligado por padrão:

| Proteção             | Detalhe                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Headers de segurança | `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin`. HSTS é opt-in. Para servir páginas, use `securityHeaders: 'web'` (CSP `default-src 'self'`, `X-Frame-Options: SAMEORIGIN`). Para API e páginas no mesmo app, mantenha o padrão e troque a CSP num middleware do `app.group()` das páginas (veja [Vindo do Express](./vindo-do-express#headers-de-seguranca-em-paginas-html)). |
| Limite de body       | 1 MiB (`bodyLimit`). Recusado já pelo `Content-Length`, com a conexão fechada (no formulário do `multipart()`, um excesso pequeno é descartado e a conexão é mantida).                                                                                                                                                                                                                                                                                                                                                                        |
| Timeouts             | `requestTimeout` 30s, `headersTimeout` 10s, `keepAliveTimeout` 5s (contra Slowloris); `handlerTimeout` 30s para o handler começar a responder (503 `HANDLER_TIMEOUT`, veja [createApp](../referencia/create-app)). O 503 não desfaz efeitos do handler.                                                                                                                                                                                                                                                                                       |
| Query                | Até 1000 pares (`queryMaxKeys`); `__proto__`, `constructor` e `prototype` são descartados.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Body JSON            | `__proto__` e `constructor.prototype` em qualquer nível, inclusive com escapes `\u`, recebem 400 (`PROTO_POISONING`). Com `protoPoisoning: 'remove'`, as chaves são descartadas e a requisição segue.                                                                                                                                                                                                                                                                                                                                         |
| Logs                 | `authorization`, `cookie`, `password`, `token`, `apiKey` e afins saem como `[REDACTED]` no logger padrão.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Erros 5xx            | Sem detalhes para o cliente.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Request id           | Ids recebidos só são aceitos se forem seguros (contra log injection).                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Host e path          | `Host` malformado → 400. O path vem do request-target com base fixa: `//evil.com/x` continua sendo esse path e não muda o host. `ctx.url` usa o host validado.                                                                                                                                                                                                                                                                                                                                                                                |

Opt-in:

```ts
import { cors, createApp, csrf, rateLimit } from 'flowingts';

createApp({
  requireSchemas: true,
  securityHeaders: { strictTransportSecurity: true }, // só atrás de HTTPS
}).beforeBody({
  middlewares: [
    cors({ origin: ['https://app.exemplo.com', 'https://*.exemplo.dev'], credentials: true }),
    rateLimit({ max: 100, windowMs: 60_000 }), // 429 + Retry-After
  ],
});
```

- **`cors()` e `rateLimit()` em [`beforeBody`](./middlewares-e-guards#antes-do-body-beforebody):** rodam antes da leitura do body. Com `app.use()` eles também funcionam, mas só depois do body: requisições com JSON inválido, acima do `bodyLimit` ou incompletas **não são contadas** pelo `rateLimit()`, o servidor paga pelo corpo de quem vai ser recusado, e os 400 e 413 da leitura saem sem os headers CORS.
- **`cors()`:** a origem é obrigatória, sem default permissivo. Responde ao preflight com 204 e envia `Vary: Origin`. Combinar `origin: '*'` com `credentials: true` gera erro.
- **Regras de origem e de host, seguras por padrão** (as mesmas para `cors()` e `allowedHosts`):

  | Regra                       | Casa com                                                                     | Não casa com                                            |
  | --------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------- |
  | `'https://app.exemplo.com'` | a mesma origem, depois de normalizar (maiúsculas, porta padrão, barra final) | `http://…`, outra porta, `app.exemplo.com.atacante.com` |
  | `'https://*.exemplo.dev'`   | qualquer subdomínio                                                          | `exemplo.dev` em si, `exemplo.dev.atacante.com`         |
  | RegExp                      | a string **inteira**, como se tivesse `^…$`                                  | qualquer casamento parcial                              |
  | função                      | o que ela decidir, sob sua responsabilidade                                  | —                                                       |
  - **RegExp sem âncora não vira brecha:** `/app\.exemplo\.com/` não aceita `app.exemplo.com.atacante.com`. As flags `g`, `y` e `m` são descartadas, então o resultado não muda entre requisições.
  - **Prefira o curinga à RegExp:** uma regex mal escrita pode ser lenta com uma entrada maliciosa (ReDoS).
  - **Regras inválidas falham na inicialização,** por exemplo uma origem sem esquema (`'app.exemplo.com'`).
- **Autenticação: `bearerAuth()` e `basicAuth()`.** São guards prontos. A verificação é sua: JWT com a biblioteca que preferir, sessão no banco, lista de chaves. O usuário devolvido vai para `ctx.state.user`.

  ```ts
  const auth = bearerAuth({ verify: async (token) => (await sessions.find(token)) ?? false });
  app.group({ guards: [auth] }, (g) => g.mount(UserRoutes));

  const painel = basicAuth({ verify: (user, pass) => safeEqual(user, 'admin') && safeEqual(pass, process.env.ADMIN_PASS!) });
  ```

  Credencial ausente, malformada ou recusada recebe **o mesmo** 401, com `WWW-Authenticate` e sem dizer o motivo. Para comparar segredos, use `safeEqual()`, que tem tempo constante e também não revela o tamanho. Use o `basicAuth` só sobre HTTPS.
- **`rateLimit()`:** guarda os contadores em memória por padrão. Para várias instâncias, implemente `RateLimitStore` (Redis etc.).
- **Encerramento do store:** se o store tiver `close()`, o app o chama no `app.close()`, uma vez por ciclo, seja o store o padrão ou o seu; não registre um `app.onClose` para ele. O `close()` é opcional e, quando existe, deve: poder ser chamado mais de uma vez ou sem nenhum `hit()` antes; não ser definitivo (um `hit()` depois dele volta a funcionar); liberar só o que o store criou (um cliente Redis que você passou a ele é encerrado por você, em `app.onClose`); e manter os contadores.
  - **Limitação:** se você envolver o middleware em outra função (`(ctx, next) => limiter(ctx, next)`), a ligação se perde. Nesse caso, crie o store e registre `app.onClose(() => store.close())`.
- **Cookies:** `ctx.setCookie()` usa `HttpOnly`, `Secure`, `SameSite=Lax` e `Path=/` por padrão (os navegadores aceitam `Secure` em `http://localhost`). Nome, `path` e `domain` são validados contra injeção de atributos, e os prefixos `__Host-` e `__Secure-` têm as regras conferidas.
- **`csrf()`: ative sempre que a autenticação usar cookies.** Métodos que alteram estado (todos menos GET, HEAD e OPTIONS) vindos de outra origem recebem 403. A checagem usa o `Sec-Fetch-Site` e, na falta dele, compara o `Origin` com a própria origem. Requisições sem esses headers (curl, servidor a servidor) passam, porque não há navegador para anexar os cookies da vítima.

  ```ts
  app.use(csrf());                                              // checagem de origem
  app.use(csrf({ trustedOrigins: ['https://app.exemplo.com'] })); // front em outra origem
  app.use(csrf({ token: true }));                               // + double-submit token
  ```

  Com `token: true`, o middleware cria o cookie `__Host-csrf` (legível pelo JS, `SameSite=Strict`) e o expõe em `ctx.state.csrfToken`; o cliente o devolve no header `X-CSRF-Token`. Rotas GET nunca devem alterar estado.

  <a id="formularios-e-csrf"></a>**Formulários HTML:** o navegador envia um `<form>` de outro site sem preflight. Registrar o [`urlencoded()`](./entrada#formularios-urlencoded) vale para o app inteiro, e a coerção faz o formulário satisfazer schemas tipados: uma rota com sessão por cookie que só esperava JSON passa a precisar do `csrf()`. O `csrf({ token: true })` recusa um `<form>` puro, porque o token só é aceito no header `X-CSRF-Token`, que um formulário não envia: para formulários sem JavaScript, use o `csrf()` por origem. Em `app.use()`, o `csrf()` roda depois da leitura do body; em `app.beforeBody()`, recusa antes dela. O mesmo vale para o [`multipart()`](./entrada#formularios-multipart), que também vale para o app inteiro, com uma diferença: o multipart é lido na rota, então o `csrf()` recusa antes da leitura mesmo em `app.use()`.
- **Atrás de proxy:** `ctx.ip`, `ctx.host` e `ctx.protocol` usam o socket e o `Host` por padrão. Com `trustProxy: 1` (o número de proxies à frente do app) ou `true` (toda a cadeia), passam a usar o `X-Forwarded-For`, o `-Host` e o `-Proto`. Só ligue isso atrás de um proxy que reescreve esses headers, porque o cliente pode forjá-los.
- **`allowedHosts`:** com `allowedHosts: ['api.exemplo.com', '*.exemplo.dev']`, qualquer outro `Host` recebe 400. Protege contra host header injection e DNS rebinding. Um host sem porta aceita qualquer porta; com porta (`'api.exemplo.com:8443'`), exige a porta exata.
- **Links absolutos** (reset de senha, redirects): prefira uma URL base da configuração em vez do host pedido pelo cliente.

## mTLS: certificado do cliente

Em APIs entre serviços e B2B, o cliente se identifica com um certificado. Com `listen({ tls })`, peça-o com `requestCert` e informe as CAs que assinam os certificados de cliente em `clientCa` (não use `ca`, que continua sendo as CAs intermediárias do certificado do **servidor**):

```ts
import { createApp, type Guard } from 'flowingts';

const onlyBilling: Guard = (ctx) => ctx.clientCertificate?.authorized === true && ctx.clientCertificate.subject.CN === 'svc-billing';

const app = createApp().group({ guards: [onlyBilling] }, (g) => g.mount(BillingRoutes));

await app.listen({
  port: 8443,
  tls: { key, cert, requestCert: true, clientCa: readFileSync('ca-clientes.pem') },
});
```

- **Padrão seguro:** com `requestCert`, `rejectUnauthorized` é `true`. Quem não apresentar um certificado assinado pela `clientCa` é recusado no handshake, antes de qualquer rota. `requestCert` sem `clientCa` falha no `listen()`.
- **`ctx.clientCertificate`** traz `subject`, `issuer`, `fingerprint256` (formato do Node, `AB:CD:...`), `serialNumber`, `validFrom`, `validTo`, `authorized`, `authorizationError` e `source` (`'tls'` ou `'proxy'`). É calculado só na primeira leitura; sem certificado, é `undefined`.
- **Decidir no guard:** com `rejectUnauthorized: false`, a conexão segue mesmo com certificado inválido ou ausente, e `authorized` e `authorizationError` dizem o que houve. Confira `authorized` antes de confiar em `subject`.
- **Troca de CA sem reiniciar:** `app.reloadTLS({ key, cert, requestCert: true, clientCa })`. As conexões abertas seguem com a CA antiga.
- **Atrás de proxy:** quando o proxy faz o mTLS, configure `trustProxy` e `clientCertHeader: 'x-client-cert'`. O app lê o certificado em PEM URL-encoded (nginx `$ssl_client_escaped_cert`) e `ctx.clientCertificate.source` é `'proxy'`. O padrão é desligado, e sem `trustProxy` o header é ignorado. Um header malformado vira `undefined`, com um aviso no log, nunca um erro 500. O app **confia no proxy** para a verificação (`authorized: true`), então o proxy precisa remover esse header quando ele vier do cliente (veja [Deploy](./deploy#mtls-atras-de-um-proxy)).
- **Fora do escopo:** revogação (CRL/OCSP), renegociação e o formato `XFCC` do Envoy.
