# Changelog

Todas as mudanças relevantes deste projeto são documentadas aqui.

O formato segue o [Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/)
e o projeto adota o [Versionamento Semântico](https://semver.org/lang/pt-BR/).
Enquanto estiver em `0.x`, a versão _minor_ sobe com funcionalidades novas ou mudanças incompatíveis,
e a _patch_ só com correções.

## [Não lançado]

## [0.26.1] - 2026-12-31

### Corrigido

Num servidor `http2` próprio com `app.callback()` (F-34). O HTTP/1.1 não muda.

- **Recusa com o corpo lido em parte deixava o stream aberto:** no 413 (JSON, `urlencoded()`, `multipart()` e upload), o cliente recebia a resposta, mas o stream não fechava no servidor, o `onResponse` não rodava e o encerramento esperava por ele. Agora, depois de escrever a resposta, o stream é encerrado com `RST_STREAM(NO_ERROR)`; a sessão e os outros streams continuam.
- **Header de conexão definido pela aplicação podia derrubar o processo:** `Keep-Alive`, `Transfer-Encoding`, `Upgrade` e outros (comuns ao repassar headers de outro serviço) faziam o Node lançar no envio, com `uncaughtException`. No HTTP/2, `Connection`, `Keep-Alive`, `Proxy-Connection`, `Transfer-Encoding`, `Upgrade` e `HTTP2-Settings` passam a ser ignorados no `setHeader` e no `appendHeader`, com log `debug`. Pelo `writeHead(status, headers)`, o Node ainda lança, e só aquele stream é encerrado.
- **`ctx.ip` vazio e `ctx.protocol` como `http` no `onResponse`**, mesmo em TLS. O `ctx.clientCertificate` continua lido sob demanda: para usá-lo no `onResponse`, leia antes.
- **`UnsupportedWarning` do Node** nas recusas do framework que pediam `Connection: close`.

## [0.26.0] - 2026-12-31

### Corrigido

- **`?toString=a` punha uma função herdada em `ctx.query` (B-17):** nomes de membro de `Object.prototype` (`toString`, `valueOf`, `hasOwnProperty` e outros) viravam um array com a função herdada, e um handler que tratava os valores como string podia responder 500. A validação também lia o membro herdado: um campo opcional com um desses nomes dava 400 mesmo ausente (no TypeBox, no Zod e com `queryParser`), e um obrigatório do tipo `Type.Unknown()` passava sem ser enviado. Agora são chaves comuns.
  - **Atenção, muda o protótipo:** o `ctx.query` montado pelo framework (sem schema ou com TypeBox), inclusive o de um `queryParser` e seus objetos aninhados, não tem mais protótipo. Com Standard Schema, vale o objeto que o validador devolver.
    - `ctx.query.hasOwnProperty(...)` deixa de existir: use `Object.hasOwn(ctx.query, ...)`.
    - `` `${ctx.query}` `` e `String(ctx.query)` lançam `TypeError` em vez de dar `[object Object]`.
    - `assert.deepStrictEqual(ctx.query, { a: '1' })` falha, pois compara o protótipo: use `{ ...ctx.query }`.
    - `JSON.stringify`, `Object.keys`, spread e desestruturação não mudam.

## [0.25.0] - 2026-12-31

### Adicionado

- **Formulário `multipart/form-data` só de texto (F-57):** `multipart()`, desligado até ser registrado: `createApp({ parsers: { 'multipart/form-data': multipart() } })`. Rotas sem `files` recebem os campos em `ctx.body`, validados com coerção, com o `bodyLimit` para o total e os `uploads.limits` para campos e partes; um arquivo recebe 400 `UNEXPECTED_FILE`. Rotas com `files` não mudam. Para uma só rota, `files: {}` já fazia isso (agora documentado; ali o `bodyLimit` não se aplica).
  - **Atenção, se algum handler lê o corpo multipart:** com o `multipart()` registrado, ler `ctx.req` (ou usar o `busboy`) **dentro do handler** deixa de funcionar nas rotas sem `files`. Mova a leitura para um middleware, como o `multer`, ou não registre o `multipart()`. Sem o registro, nada muda.
  - Diferente do JSON, o multipart é lido depois dos middlewares e guards: neles, `ctx.body` é `undefined`.

### Corrigido

- **Campo de formulário chamado `toString` no upload:** os campos de texto iam para um objeto com protótipo, e um campo `toString` (ou `valueOf`) virava um array com a função herdada. Agora `ctx.body` das rotas com `files` não tem protótipo (`ctx.body.hasOwnProperty` deixa de existir; use `Object.hasOwn`), e campos repetidos não recopiam o array.

### Segurança

- **CSRF:** o navegador envia multipart de outro site sem preflight, e o `multipart()` vale para o app inteiro. Com sessão por cookie, use o `csrf()`.

## [0.24.0] - 2026-12-31

### Adicionado

- **Parser de formulário nativo (F-52):** `urlencoded()`, desligado até ser registrado: `createApp({ parsers: { 'application/x-www-form-urlencoded': urlencoded() } })`. Chaves repetidas viram array, o objeto não tem protótipo, `maxFields` (padrão 1000) recusa com 413 `TOO_MANY_FIELDS` antes de decodificar e um `charset` diferente de `utf-8`/`us-ascii` recebe 415 `UNSUPPORTED_CHARSET`. Com TypeBox, o formulário é validado com coerção, como a query; o body JSON continua estrito. O OpenAPI não muda. Apps sem o parser e parsers próprios não mudam.

### Segurança

- **O parser de formulário publicado nos guias e no exemplo tinha custo quadrático:** quem o copiou deve trocá-lo pelo `urlencoded()`. O `[...atual, valor]` recopiava o array a cada repetição da chave (80 KB de `a&a&a…` ocupavam o event loop por segundos). Trocar por `push` não basta no Node 26: o próprio `URLSearchParams` é quadrático com nomes sem `=`, o que o parser nativo contorna.
- **CSRF:** registrar um parser de formulário vale para o app inteiro. Com sessão por cookie, use o `csrf()`.

## [0.23.2] - 2026-12-30

### Corrigido

- **Documentação revisada contra a 0.23.1:** a página inicial não diz mais que CSRF, CORS e rate limit vêm ligados (são opt-in); recursos já entregues saíram de "planejados" (parser de query, validador plugável e mTLS); a referência do `createApp` ganhou `uploads`, `clientCertHeader` e `unreachableHosts`; e os guias passaram a cobrir os códigos dos limites de upload, o NDJSON entre os retornos e o que o `close()` espera. O código não muda.

## [0.23.1] - 2026-12-30

### Adicionado

- **Suíte de integração (F-56, fase 1):** `pnpm test:integration` roda, fora do `pnpm test`, o app como processo filho e recebe sinais de verdade: shutdown com requisições lentas, keep-alive ociosas, SSE, download e upload em andamento, `drainDelayMs`, prazo esgotado e segundo sinal. Roda no CI em Node 22 e 26. Só para quem contribui: o pacote publicado não muda.

### Corrigido

- **`app.close()` truncava a resposta que o cliente ainda estava lendo (B-16):** com o `res.end()` já chamado e bytes ainda por enviar (um `ctx.send(Buffer)` grande, por exemplo), o shutdown, direto ou por sinal, destruía a conexão, em HTTP e HTTPS, e o `onResponse` ainda informava `completed`. Agora a resposta é entregue inteira e a conexão é fechada depois.
  - **O `close()` pode demorar mais:** ele passa a esperar o cliente que não terminou de ler, até o prazo (10 s por padrão). Antes voltava na hora, truncando. Isso pode aparecer em testes que não leem um corpo maior que os buffers do socket; `app.close(0)` corta na hora. Conexões ociosas continuam fechando logo, e SSE continua sendo encerrado sem esperar.

## [0.23.0] - 2026-12-30

### Adicionado

- **Prazo de execução do handler (F-54):** `timeouts.handlerTimeout`, `@Timeout(ms)` na classe ou no método e a opção `timeout` de `group()`, `mount()` e da rota manual. Estourado antes de a resposta começar, o cliente recebe 503 `HANDLER_TIMEOUT`, o `ctx.signal` é cancelado com `code: 'TIMEOUT'` e o `onResponse` recebe `outcome: 'aborted'`. Só o handler assíncrono é coberto: não valem para o prazo o body, o upload, o `beforeBody`, os middlewares, os guards nem as respostas já iniciadas (SSE, NDJSON, `Readable`, arquivos). Um middleware que trata o erro do prazo precisa responder com `await`; sem resposta (inclusive um `ctx.sendFile()` sem `await`), o app envia o 503.

### Alterado

- **O handler tem prazo de 30 s por padrão.** **Migração:** se algum handler leva mais que isso para começar a responder (relatórios, chamadas a LLM), aumente o prazo da rota com `@Timeout(ms)`, ou use `createApp({ timeouts: { handlerTimeout: 0 } })` para o comportamento anterior. Handlers que leem `ctx.req` direto contam o recebimento no prazo.
  - **503 não desfaz efeitos:** o handler que ignora o `ctx.signal` continua rodando e pode gravar depois de o cliente receber o erro; uma nova tentativa duplica a operação. Passe o `ctx.signal` adiante, configure o timeout do driver e use chave de idempotência.

## [0.22.1] - 2026-12-30

### Corrigido

- **`ctx.signal` nascia cancelado depois que o body era lido (B-15):** num `POST` com o cliente conectado (JSON, upload com `files` ou leitura manual de `ctx.req`), o signal já vinha com `CLIENT_DISCONNECTED`. Com isso, `fetch` e consultas que o recebiam eram cancelados na hora, `ctx.sse()` fechava ao abrir, NDJSON respondia 200 com o corpo vazio, e `ctx.abortReason`, o `outcome` do `onResponse`, o log `request aborted` e a métrica `flowing.request.aborted` indicavam um abort que não houve. A desconexão real continua cancelando.

## [0.22.0] - 2026-12-30

### Adicionado

- **`app.beforeBody({ middlewares, guards })` (F-53):** roda antes da leitura do body, para recusar por rate limit, CORS ou credencial sem receber nem parsear o corpo. `rateLimit()`, `cors()`, `csrf()`, `bearerAuth()` e `basicAuth()` funcionam ali sem mudança, e o `close()` do store do `rateLimit()` é chamado no `app.close()`. Vale para o app inteiro (ainda não houve roteamento). Uma recusa com o corpo ainda chegando responde com `Connection: close`. Apps sem `beforeBody` não mudam.
  - **Se você usa `app.use(rateLimit())`:** com o body lido antes, requisições com JSON inválido, acima do `bodyLimit` ou incompletas não são contadas pelo limitador. Para contá-las, mova o `rateLimit()` (e o `cors()`, para os 400 e 413 levarem os headers) para `app.beforeBody({ middlewares })`, sem deixá-los também no `use()`.

## [0.21.0] - 2026-12-30

### Mudou

- **O app agora chama `close()` no store do `rateLimit()` (S-13):** `RateLimitStore` ganhou um `close()` opcional. Se o seu store já tem um `close()`, o `app.close()` passa a chamá-lo, uma vez por ciclo. **Migração:** remova o `app.onClose(() => store.close())` manual, para não fechar duas vezes. O `close()` deve ser idempotente, não definitivo (um `hit()` posterior funciona), liberar só o que o store criou e manter os contadores. Um `close()` com retorno diferente de `void | Promise<void>` deixa de compilar.

### Corrigido

- **Timer do rate limit em memória nunca era encerrado (S-13):** o `MemoryRateLimitStore` agora cria o timer de limpeza só no primeiro `hit()` e o encerra no `app.close()`, então criar e fechar vários apps não acumula stores na memória.
- **HTTP/2 com `app.callback()` (F-34):** num servidor `http2` em modo compat, toda requisição sem `Host` recebia 400 `INVALID_HOST`, porque os clientes HTTP/2 enviam `:authority`. Agora ele vale como o host (`ctx.host`, `allowedHosts`, virtual hosts e `ctx.url`), e um `Host` diferente do `:authority` recebe 400 `INVALID_HOST`. O HTTP/1.1 não muda.

## [0.20.0] - 2026-12-04

### Adicionado

- **mTLS (F-36):** `listen({ tls: { requestCert, rejectUnauthorized, clientCa } })` pede o certificado do cliente (recusa no handshake por padrão; `requestCert` sem `clientCa` falha no `listen()`), e `ctx.clientCertificate` (`ClientCertificate`: `subject`, `issuer`, `fingerprint256`, `serialNumber`, `validFrom`, `validTo`, `authorized`, `authorizationError`, `source`) o expõe, calculado só na primeira leitura. Atrás de um proxy, `createApp({ trustProxy, clientCertHeader })` lê o certificado em PEM URL-encoded de um header (desligado por padrão; header malformado vira `undefined` com aviso no log). `reloadTLS()` aceita os novos campos. Guias de segurança e deploy atualizados.

### Documentação

- **Navegação do site (F-44):** subtítulo sob a trilha de cada guia (o `description` do frontmatter, que também vira `<meta name="description">` e entra no `llms.txt`), selo "Novo" na barra lateral para os guias alterados na minor atual (`badge` em `guideGroups`; some sozinho na minor seguinte) e o changelog como página do site (`/changelog`), com item no menu e no card de versão.
- Guia de deploy: seção "Memória ao servir arquivos", que explica por que o RSS sobe a um teto com muitos downloads simultâneos (o V8 troca memória por vazão) e como limitá-lo com `--max-semi-space-size`, com a medição.

## [0.19.2] - 2026-12-04

### Documentação

- **Guia "Vindo do Express":** nova seção "Diferenças de comportamento" com `cors()` recusando `origin: '*'` com credenciais, `app.static()` com pasta inexistente, CSP padrão (`api`) em páginas HTML (preset `web` e troca por middleware de grupo) e o parser de formulários `application/x-www-form-urlencoded`, que ganhou a linha `express.urlencoded()` na tabela.
- **Exemplo `examples/form-urlencoded/`:** parser urlencoded que preserva chaves repetidas e descarta `__proto__`, `constructor` e `prototype`, com testes. O exemplo de `Formatos de entrada` deixa de perder chaves repetidas.
- O site publica `llms.txt`, `llms-full.txt` e uma cópia em Markdown de cada guia (`/guia/rotas.md`), no formato de [llmstxt.org](https://llmstxt.org). Assistentes de IA (Copilot, Cursor, Claude) leem a documentação do FlowingTS antes de gerar código.

## [0.19.1] - 2026-11-12

### Corrigido

- **Upload recusado logo no começo deixava o arquivo temporário no disco:** o arquivo é aberto de forma assíncrona, e
  uma recusa antes da abertura (tamanho, tipo) fazia a limpeza rodar antes de o arquivo existir. Agora a limpeza
  espera a gravação fechar. Quem usa a 0.19.0 com rotas de upload deve atualizar.

## [0.19.0] - 2026-11-08

### Mudou

- **O projeto agora se chama FlowingTS, e o pacote, `flowingts`.** O nome antigo era difícil de escrever e de lembrar.
  O código é o mesmo da 0.18.1; para migrar, troque a dependência e os imports:

  ```sh
  pnpm remove sashiko && pnpm add flowingts
  ```

  ```ts
  import { createApp, Get, Router } from 'flowingts'; // antes: from 'sashiko'
  ```

  Também mudam o tipo `SashikoApp` (agora `FlowingApp`), o prefixo das mensagens de erro (`[flowing]`), os atributos
  do OpenTelemetry (`flowing.*`, antes `sashiko.*`), o nome do tracer e do meter (`flowingts`) e o prefixo dos
  arquivos temporários de upload (`flowing-upload-`). O repositório passou para `code-cfernandes/flowing` (os links
  antigos redirecionam) e a documentação, para `code-cfernandes.github.io/flowing`. O pacote `sashiko` fica depreciado,
  apontando para o novo.

## [0.18.1] - 2026-11-08

### Corrigido

- **Upload recusado deixava o temporário aberto:** cada recusa no meio do arquivo (tamanho, tipo, campo inesperado)
  mantinha o descritor do arquivo temporário aberto, até esgotar os descritores do processo. Agora as gravações em
  andamento são fechadas na recusa.
- **Corpo multipart truncado derrubava o processo:** o erro do leitor de multipart não era tratado e virava exceção não
  capturada. Agora responde 400 `INVALID_MULTIPART`.
- **Descarte do corpo recusado com prazo:** além do limite de 1 MB, o descarte para depois de 2 segundos, e a resposta
  sai com `Connection: close`; um cliente lento não segura a conexão.

Quem usa a 0.18.0 com rotas de upload deve atualizar.

## [0.18.0] - 2026-11-08

### Adicionado

- **Upload de arquivos nativo:** `files` no contrato da rota (`{ pdf: { required, maxSize, maxCount, types, verify } }`),
  com `ctx.file()` e `ctx.files()` tipados pelos nomes declarados. Arquivos, limites, tipos e obrigatórios são
  conferidos antes do handler (413 e 400 em Problem Details); os campos de texto do formulário chegam em `ctx.body`,
  validados pelo contrato com conversão de texto. Os arquivos ficam em temporários com nome gerado, apagados quando a
  resposta termina, inclusive em erro e cancelamento. Rotas sem `files` não leem o multipart (o `multer` continua
  funcionando).
- **Conferência do conteúdo:** `types` confere também os primeiros bytes do arquivo (um executável enviado como PDF é
  recusado), com a `magic-bytes.js`. `detectors.fileType(fileTypeFromBuffer)` liga o `file-type`, instalado pela
  aplicação, para confirmar documentos do Office.
- **Limites globais:** `createApp({ uploads: { limits, tempDir, detect } })`; a rota só pode restringi-los.
- **OpenAPI:** rotas com `files` saem como `multipart/form-data`, com os arquivos em `format: binary`.
- Duas dependências de runtime novas, ambas sem dependências próprias: `@fastify/busboy` (o leitor de multipart) e
  `magic-bytes.js` (a detecção de tipo). Justificativas no SECURITY.md.

### Desempenho

- Respostas em stream (`static()`, `sendFile()`, `ctx.send(readable)`) usam `.pipe()` em vez do `pipeline()`: no
  cenário de arquivos estáticos sob carga (64 KB, 200 conexões), o heap reservado (`heapTotal`) cai de 88 a 160 MB
  para ~65 MB estáveis, e o RSS de pico de 210 a 300 MB para 209 a 218 MB, sem perda de vazão. Arquivos do disco deixam de entrar no conjunto de streams que o `close()` avisa (eles
  terminam sozinhos).

### Documentação

- Guia "Upload de arquivos" (regras, conteúdo, limites, OpenAPI, receita de S3/MinIO, segurança) e o upload nativo no
  guia "Vindo do Express".

## [0.17.0] - 2026-11-08

### Adicionado

- **Contratos em Zod, Valibot ou ArkType:** `createApp({ contracts: contracts.standard() })` usa schemas Standard
  Schema como contrato das rotas, sem dependência nova. O valor validado pelo schema (com `trim`, `default`,
  `transform`) vira o `ctx.body`, o `ctx.query` e o `ctx.params`, com os tipos do próprio schema; a resposta é
  filtrada pelo schema do status; validação assíncrona funciona na entrada; o OpenAPI usa o `toJSONSchema` informado.
  Sem a opção, vale o `contracts.native()`, o comportamento de sempre. Um motor por app: um schema de outro motor falha
  no registro da rota.
- **Parsers de body por tipo de mídia:** `createApp({ parsers: { 'application/yaml': (raw) => ... } })`, com o
  `bodyLimit`, a proteção contra prototype pollution e a validação do contrato valendo para todos.
- **Query parser próprio:** `createApp({ queryParser })`, para sintaxes aninhadas como `?filter[status]=ativo` com o
  `qs`. O retorno passa por um filtro recursivo de chaves perigosas, e um parser que falha gera 400.

### Documentação

- Guia "Formatos de entrada" (parsers e query parser), seção do motor de contratos no guia de schemas, Zod nativo no
  guia "Vindo do Express" e o exemplo `examples/contracts-zod`.

## [0.16.1] - 2026-11-08

### Corrigido

- **Projetos CommonJS conseguem usar o pacote.** Os `exports` do `package.json` só declaravam a condição `import`, e um
  `require('sashiko')` falhava com `ERR_PACKAGE_PATH_NOT_EXPORTED`. Com a condição `default`, um projeto CommonJS
  (inclusive TypeScript compilando para CommonJS) carrega o Sashiko pelo `require()` do Node.js 22.12 ou mais recente.
  O CI passa a conferir isso nas três versões do Node.

### Documentação

- Guia "Vindo do Express": equivalências, projeto em CommonJS, schemas em Zod como contrato da rota e middlewares do
  Express (como o `multer`) dentro do Sashiko.
- Guia de schemas: entrada e saída são schemas diferentes (um POST que responde só com uma mensagem, ou só com o status).

## [0.16.0] - 2026-11-07

### Adicionado

- **Hooks com escopo:** os decorators `@OnSend`, `@OnResponse` e `@OnError`, na classe ou no método, e a opção `hooks`
  no `group()`, no `mount()` e na rota manual. São os mesmos hooks do app, com a mesma assinatura, que só rodam
  quando uma rota daquele escopo atendeu. Ordem de fora para dentro, como os middlewares: no `onSend` e no
  `onResponse`, os do app vêm primeiro; no `onError`, os do escopo mais específico vêm primeiro, e quem responder
  encerra a cadeia. Uma rota sem hooks não paga nada por requisição.

## [0.15.2] - 2026-11-07

### Documentação

- **Site de documentação** em https://code-cfernandes.github.io/sashiko/, com os guias, a referência de `createApp(options)` e
  a referência completa da API, gerada do código. O README passa a ser a porta de entrada, com o exemplo, os
  requisitos e o mapa do site.
- **Exemplos executáveis**, testados no CI: CRUD com SQLite, autenticação com JWT, chat com SSE e OpenTelemetry com
  Jaeger.

## [0.15.1] - 2026-11-07

### Alterado

- Reorganização interna da observabilidade, sem mudança de comportamento nem de API: os hooks `onRequest` e
  `onResponse`, o `logRequests` e o `telemetry` passam por um único componente, e o modelo da requisição deixa de
  depender da integração com o OpenTelemetry. Vazão, memória e alocação por requisição seguem iguais às da 0.15.0.

## [0.15.0] - 2026-11-07

### Adicionado

- **`createApp({ telemetry: otel })`:** OpenTelemetry nativo, com o `@opentelemetry/api` que a aplicação já usa, sem
  dependência nova. Com a auto-instrumentação HTTP, enriquece o span dela (nome `GET /users/:id`, `http.route`,
  exceções com a fase); sem ela, cria o span SERVER a partir do `traceparent` e roda o handler dentro dele. Gera
  `http.server.request.duration`, `http.server.active_requests`, `sashiko.stream.duration` e
  `sashiko.request.aborted`, com o template da rota como atributo.
- **`ctx.route`:** a rota que atende a requisição, com o template já com os prefixos (`/v1/users/:id`), a classe, o
  método e a regra de virtual host que venceu.
- **`app.onRequest(ctx)`:** hook síncrono no início de toda requisição, antes da validação do `Host`.
- **`onResponse` com mais dados:** além de `status` e `ms`, recebe `outcome` (`completed`, `aborted`, `error`),
  `abortReason`, `ttfbMs`, `streaming`, `route`, `error` e `errorPhase`.
- **`onError(err, ctx, phase)`:** a etapa em que o erro chegou (`middleware`, `guard`, `validation`, `handler`,
  `response`).
- **Motivo tipado do cancelamento:** `ctx.signal.reason` é um `RequestAbortedError` com `code` (`CLIENT_DISCONNECTED`
  ou `SHUTDOWN`), com as mesmas mensagens de antes. `ctx.abortReason` é o atalho.
- **Trace W3C:** `ctx.trace` com o `traceparent` recebido, validado pela especificação. O `ctx.log` leva o `traceId`.
- **Logger:** níveis `trace` e `fatal` (opcionais na interface `Logger`) e `consoleLogger({ stream: 'stdout' })`.

### Alterado

- **`onResponse` roda exatamente uma vez em todos os caminhos.** Antes, escutava o evento `finish` e não rodava em
  requisições canceladas pelo cliente nem com `Host` inválido. Quem usa o hook para métricas passa a ver essas
  requisições, com `outcome: 'aborted'` ou status 400. O `logRequests` registra os cancelamentos como `request
  aborted`.
- **`ctx.id` a partir do trace:** quando a requisição chega com um `traceparent` válido e sem `X-Request-Id`, o
  `ctx.id` (e o `X-Request-Id` da resposta) passa a ser o `traceId`, com 32 caracteres hex, em vez de um UUID.

## [0.14.0] - 2026-11-07

### Alterado

- **Menos memória e mais vazão.** O app deixou de guardar todas as respostas em andamento para o `close()`. Esse
  conjunto fazia cada resposta, com a requisição e o parser do Node, sobreviver às coletas rápidas do V8 e ir para
  a memória de longa duração. No benchmark (`GET` simples, 100 conexões, pipelining 10), o RSS de pico caiu de
  cerca de 223 MB para 124 MB, as coletas completas sumiram e a vazão subiu cerca de 24%. O `close()` mantém o
  mesmo comportamento: respostas em andamento numa conexão keep-alive saem com `Connection: close`, streams
  abertos (SSE, NDJSON, `Readable`) são cancelados e as conexões fecham assim que ficam ociosas.
- O request-target é lido sem criar um objeto `URL` quando o path é simples e já normalizado. Qualquer outro caso
  (absolute-form, `%`, `\`, `//`, segmentos `.` e `..`) usa o caminho completo, com o mesmo resultado de antes.
- A query só é interpretada quando `ctx.query` é lido, e `ctx.params` e `ctx.state` são criados no primeiro acesso.
- Rotas e middlewares síncronos não criam `Promise` no caminho da requisição.

## [0.13.0] - 2026-11-07

### Alterado

- **Incompatível: middlewares globais seguem o modelo onion do Koa, como o README já documentava.** O código depois
  do `await next()` num `app.use()` agora roda **depois** do roteamento e do handler (antes, rodava antes da
  rota). Medir o tempo da requisição, ler `ctx.sentBody` ou pós-processar a resposta passa a funcionar como
  documentado. **Migração:** um middleware global que, depois do `next()`, alterava headers ou o estado esperando
  que isso valesse para a rota deve fazer essa alteração **antes** do `next()`.
- **Incompatível: um middleware global que não chama `next()` nem responde interrompe a requisição.** Antes, a
  rota rodava mesmo assim: um middleware de autenticação que esquecesse o `throw` liberava o acesso. Agora o
  handler não roda, o app responde 404 e registra um aviso. **Migração:** para bloquear, lance um erro
  (`throw unauthorized()`) ou responda; para seguir, chame `next()`.
- **Incompatível: o host validado é o host roteado.** Um middleware que reescreve `req.headers.host` não muda mais
  o roteamento por virtual host. Antes, isso permitia contornar o `allowedHosts`, que é conferido antes dos
  middlewares. **Migração:** para mapear hosts, use regras de `host` no `mount()`/`group()` ou `trustProxy` com o
  `X-Forwarded-Host` do proxy.
- Um cliente que desconecta no meio de um arquivo ou stream é registrado em nível `debug` (`client disconnected
  during stream`), e não mais como erro `stream failed`. Falhas da fonte (leitura do disco) continuam em `error`.

### Desempenho

- Refatoração interna guiada por benchmark e profiling (sem mudança de API pública):
  - `app.ts` dividido em registro, rotas do framework, servidor e pipeline da requisição;
  - `ctx.url`, `ctx.query` e `ctx.log` criados no primeiro acesso, e `host`/`protocol` memoizados;
  - logger padrão com a configuração compartilhada entre os filhos;
  - programa de cada rota e cadeias de middlewares montados no registro;
  - callback da requisição sem closures, `Content-Type` escrito uma vez e `ctx.sentBody` convertido só se lido.
    Os números, a metodologia e a atribuição de cada ganho estão no PR e em `docs/ARCHITECTURE.md`.

## [0.12.2] - 2026-11-06

### Corrigido

- `ctx.sse()` aberto depois de uma desconexão já ocorrida (num `await` anterior) ficava aberto: o heartbeat
  continuava e o `onClose` nunca era chamado. Agora o stream fecha na hora.
- `inject()` de uma resposta bem-sucedida cancelava o `ctx.signal`. A troca para `writableEnded` anunciada na
  0.12.1 não tinha entrado no código; agora entrou, nos dois pontos da detecção de desconexão.
- `heartbeatMs` e `retry` acima de 2147483647 ms eram aceitos, e o Node os reduzia para 1 ms (heartbeat
  contínuo). Agora são recusados.
- `data` do SSE que não vira JSON (`Symbol`, função, `BigInt`, objeto circular) gerava um erro interno ou cru.
  Agora gera uma mensagem clara, sem escrever um evento parcial.
- Um segundo `ctx.sendFile()` depois de a resposta ter saído ainda alterava os headers. Agora é ignorado, como
  `ctx.json()` e `ctx.send()`.

## [0.12.1] - 2026-11-06

### Corrigido

- `ctx.signal` não era cancelado se o cliente desconectasse antes do primeiro acesso a ele (por exemplo,
  durante um `await` anterior), porque o evento de fechamento já tinha passado. Agora nasce cancelado.
- `If-Range` seguia regras mais frouxas que a RFC 9110. Um ETag (os nossos são fracos) autorizava resposta
  parcial, e uma data posterior ao `Last-Modified` também. Agora só uma data exatamente igual autoriza o `Range`.
- `Range` era processado em `HEAD`, que respondia 206, e uma unidade desconhecida (`items=0-1`) ou uma
  sintaxe inválida recebia 416. Agora o `Range` só vale para `GET`, e o resto é ignorado (200 com o arquivo
  inteiro).
- `ctx.sse()`: `heartbeatMs` e `retry` negativos ou fracionários são recusados (um heartbeat negativo virava
  envio contínuo). Um `id` com U+0000, que o navegador ignoraria, é recusado. `data` ausente gera um erro
  claro, em vez de uma falha interna.
- `static()` não existia no retorno de `mount()`: `app.mount(X).static(...)` falhava em JavaScript (em
  TypeScript, nem compilava). Agora existe e respeita o escopo do grupo.
- `static()` não funcionava com `requireSchemas: true`, que exigia schema de resposta das rotas de arquivo. As
  rotas internas agora ficam fora dessa exigência.
- `ctx.sendFile()` sem `await`/`return` no handler respondia 200 vazio, e um erro (404, por exemplo) virava um
  `unhandledRejection`, que derruba o processo no Node. Agora o app aguarda o envio pendente, e o erro passa
  pelo tratamento normal.
- `inject()` não emitia `finish`/`close`. Com isso, `onResponse` e `logRequests` não rodavam em testes, e cada
  `inject()` ficava para sempre entre as respostas em andamento do app (vazamento de memória em suítes longas).

## [0.12.0] - 2026-11-06

### Adicionado

- Arquivos estáticos: `app.static(prefix, root, opts)` e `g.static()` dentro de `group()`, como rotas `GET`/`HEAD`.
  - Proteção contra path traversal: `..` codificado, symlinks para fora da raiz, barra invertida e byte nulo.
  - Arquivos ocultos negados por padrão e diretórios nunca listados (com `index` opcional).
  - `ETag`/`Last-Modified` com 304, `Range` com 206/416 e `If-Range`, `Cache-Control` (`maxAge`, `immutable`).
  - Tabela de tipos sem dependência e `fallback` para SPA. Ficam fora do OpenAPI.
- `ctx.sendFile(path, { root, download, ... })`, com `Content-Disposition` em UTF-8.
- `ctx.sse()`: Server-Sent Events, com heartbeat, `retry`, `Last-Event-ID`, `onClose`, eventos multilinha e
  recusa de quebra de linha em `event`/`id`.
- Async iterables como retorno do handler viram NDJSON (`application/x-ndjson`), com schema por item.
- `ctx.signal`: um `AbortSignal` cancelado quando o cliente desconecta. No shutdown, os streams já iniciados
  (SSE, NDJSON) são cancelados e fecham na hora, sem segurar o encerramento até o prazo.
- Tipos `StaticOptions`, `SendFileOptions`, `FileOptions`, `SseStream`, `SseEvent` e `SseOptions`.

## [0.11.4] - 2026-11-06

### Corrigido

- `health()` ou `openapi()` chamados dentro do callback de um `group()` não enxergavam as rotas ainda pendentes do
  grupo e podiam encobri-las. Se o grupo falhasse, a configuração ficava aplicada mesmo assim. Agora as duas
  chamadas são recusadas enquanto um `group()` está em andamento, porque configuram o app e não o grupo.

## [0.11.3] - 2026-11-06

### Corrigido

- Atomicidade de cada `mount()` dentro de um `group()`: quando um `mount()` falhava no meio (por exemplo, um
  conflito na segunda rota) e o callback capturava o erro, as rotas anteriores desse `mount()` eram efetivadas
  com o grupo. Agora cada `mount()` e cada rota manual restauram o lote ao estado anterior quando falham.
- `health()` e `openapi()` encobriam, sem aviso, uma rota GET do usuário com o mesmo path. Agora o conflito gera
  erro no registro, em qualquer ordem, e também entre os dois.
- Healthchecks com `allowedHosts`: sondas do Kubernetes e do ECS, que mandam o IP do pod no `Host`, recebiam 400
  e tiravam a instância de rotação. Agora o `/livez` e o `/readyz` aceitam qualquer host válido (um `Host`
  malformado continua 400). `health({ anyHost: false })` mantém o comportamento estrito.
- `/readyz/`, `/livez/`, `/openapi.json/` e `/docs/` (com barra final) respondiam 404, ao contrário das rotas
  normais.
- `reloadTLS()` com `sni` não tinha efeito quando o `listen({ tls })` original não tinha `sni`.

### Observação

- Um `Set-Cookie` (ou outro header) definido pelo handler antes de lançar um erro continua na resposta de erro,
  como no Express e no Fastify. Se o handler cria uma sessão, crie-a só depois das operações que podem falhar.

## [0.11.2] - 2026-11-06

### Corrigido

- `group()` assíncrono: um `g.mount()` chamado depois de um `await` registrava a rota fora da transação do
  grupo. Agora o escopo do grupo é invalidado quando o callback termina, e qualquer `mount()`, `get()` ou
  `group()` posterior gera erro, inclusive nos `MountedGroup` criados dentro dele. A Promise do callback
  recebe um handler, então não há `unhandledRejection`, e o erro vai para o log.
- Grupo aninhado que falha com o erro capturado pelo grupo externo: as rotas do aninhado eram efetivadas
  junto com as do externo. Agora só a parte do aninhado é descartada.
- OpenAPI por host: `/users` e `/users/` são tratados como o mesmo path na seleção da rota documentada, como no
  roteador. Antes, a rota documentada podia ser outra. A conferência de duplicidade dentro de um `group()`
  também usa a forma canônica.

## [0.11.1] - 2026-11-06

### Corrigido

- OpenAPI por host documentava, em alguns casos, uma rota diferente da executada. Quando uma rota global e uma
  com host tinham o mesmo método e path, o documento podia mostrar a global, conforme a ordem de registro.
  Agora o documento usa a mesma seleção do roteador.
- Prioridade entre curingas sobrepostos: `*.api.exemplo.com` vence `*.exemplo.com` independentemente da ordem
  de registro, por uma estratégia de host própria no roteador. A ordem é exato → curinga mais específico →
  RegExp (na ordem de registro) → sem host.
- Registro atômico: um conflito no `mount()`, numa lista de hosts ou num `group()` não deixa rotas parciais
  registradas. A validação vem antes do registro, e um conflito tardio desfaz o que já tinha entrado.
- `group()` com callback assíncrono, que devolve um thenable, ou que lança erro não deixa rotas registradas.
- `unreachableHosts` deixou de recusar configurações válidas: um curinga com um host permitido dentro dele, e um
  host exato com `allowedHosts` com porta. Quando não dá para provar a interseção (RegExp), só avisa no log, uma
  vez por `mount` e host.
- A conferência de rota duplicada considera `/x` e `/x/` como a mesma rota, como o roteador.

## [0.11.0] - 2026-11-06

### Adicionado

- Virtual hosts: `mount(X, { host })` e `group({ host }, …)`, com string exata, `*.dominio` (qualquer profundidade)
  ou RegExp de casamento inteiro, ou uma lista. A prioridade é host exato → curinga/RegExp → rota sem host. O
  roteamento usa o `ctx.hostname` validado (com `trustProxy`), e o 404 e o 405 são calculados por host.
- `AppOptions.unreachableHosts` (`'error'` por padrão, `'warn'` ou `'off'`): uma rota com `host` fora do
  `allowedHosts` falha no registro.
- OpenAPI por host: o `/openapi.json` documenta as rotas do host da requisição mais as sem host, e
  `openapiDocument({ host })` gera o documento de um host. Tipo `HostOption`.

### Alterado

- `openapiDocument()` sem `host` traz só as rotas sem restrição de host. Apps sem virtual hosts não mudam.

## [0.10.0] - 2026-11-06

### Adicionado

- Guards de autenticação `bearerAuth({ verify })` e `basicAuth({ verify })`. O usuário vai para `ctx.state.user`,
  e qualquer falha recebe o mesmo 401 com `WWW-Authenticate`, sem revelar o motivo. `safeEqual()` compara
  segredos em tempo constante.
- `consoleLogger({ redact })` mascara chaves sensíveis em qualquer nível. Por padrão: `authorization`,
  `cookie`, `password`, `token` e afins; `DEFAULT_REDACT_KEYS` e `redactValue()` são exportados.
- `app.health({ checks, timeoutMs, live, ready, guards, middlewares })`: `/livez` e `/readyz`. Os checks rodam em
  paralelo, com timeout. O `/readyz` responde 503 se algum check falhar e durante o encerramento, sem expor o
  motivo, que vai para o log. As rotas são servidas antes dos middlewares globais.
- `shutdown.drainDelayMs`: espera com o `/readyz` em 503 antes de fechar o servidor, para o load balancer tirar
  a instância de rotação.
- `consoleLogger({ format: 'json' })`: uma linha JSON por evento (`level`, `time`, `msg`), com erros
  serializados e ciclos tratados.
- README: seção "Deploy em produção", com exemplo e checklist.
- Desenvolvimento: lint e formatação com Biome (`pnpm lint`, `pnpm format`, `pnpm check`), um job de lint no CI
  e `pnpm check` no `prepublishOnly`. Não muda nada no pacote publicado.
- `SECURITY.md`, com como reportar vulnerabilidades e a política de dependências, e Dependabot semanal para
  npm e GitHub Actions.

### Alterado

- **Incompatível:** um body JSON com `__proto__` ou `constructor.prototype`, em qualquer nível, recebe 400
  (`PROTO_POISONING`). **Migração:** se esses bodies precisarem passar, use `createApp({ protoPoisoning:
  'remove' })`, que descarta as chaves.
- **Incompatível:** o `consoleLogger` padrão passa a mascarar chaves sensíveis nos dados logados. **Migração:**
  `consoleLogger({ redact: false })` volta ao comportamento anterior.

## [0.9.0] - 2026-11-06

### Adicionado

- HTTPS no `app.listen({ tls: { key, cert } })` (ou `pfx` + `passphrase`), com os mesmos timeouts, o mesmo
  encerramento gracioso, o `close()` e o `onClose` do HTTP. TLS 1.2 é o mínimo (`minVersion: 'TLSv1.3'` é
  opcional), e um certificado inválido falha no `listen()`.
- SNI: `tls.sni` com um certificado por domínio e curinga de um nível (`'*.exemplo.dev'`).
- `app.reloadTLS()` troca os certificados sem reiniciar, para renovação ou ACME externo. Um certificado
  inválido mantém os atuais.
- Tipos `TlsOptions` e `TlsCertificate`. O `listen()` com `tls` é tipado como `https.Server`.

## [0.8.0] - 2026-11-06

### Adicionado

- `app.group({ prefix, middlewares, guards }, (g) => g.mount(A).mount(B))`: prefixo, middlewares e guards
  comuns a vários `mount()`. Os prefixos se somam (e podem ter parâmetros), e a ordem é grupo → `mount()` →
  classe → método. Grupos podem ser aninhados, e o encadeamento (`.mount()`, `.get()`) continua no grupo.
  Também disponível a partir do retorno de `mount()`. Tipos `GroupOptions` e `RouteGroupScope`.

## [0.7.0] - 2026-11-06

### Alterado

- **Incompatível:** todos os erros (`HttpError`, validação, JSON inválido, body grande demais, 404, 405, 406,
  `Host` inválido, guards, CSRF e rate limit) saem no formato Problem Details (RFC 9457), com
  `Content-Type: application/problem+json`: `{ type, title, status, detail?, code?, details? }`. A mensagem
  passa de `error` para `detail`, e o `code` do `HttpError` agora chega ao cliente. No 405, `allowed` passa
  para `details.allowed`. **Migração:** leia `detail` (ou `title`) no lugar de `error`, ou mantenha o formato
  antigo com `createApp({ formatError: (p) => ({ error: p.detail ?? p.title, details: p.details }) })`.

### Adicionado

- `AppOptions.formatError`, para personalizar o corpo de todos os erros.
- Opção `type` no `HttpError` (URI do tipo do problema) e os tipos `ProblemDetails` e `ErrorFormatter`.
- Códigos `INVALID_JSON`, `PAYLOAD_TOO_LARGE`, `METHOD_NOT_ALLOWED` e `INVALID_HOST` nos erros do framework.
- Path e `params` conferidos. Em compilação, um parâmetro do path ausente no schema de `params` do verbo é
  erro de tipo. No `app.mount()`, path x schema são conferidos nos dois sentidos, com o prefixo, e paths
  malformados (`/:`, nome repetido, regex aberta, `*` no meio) falham com a rota na mensagem.
- `Context<'/:org/users/:id'>` tipa `ctx.params` pelo path; tipos `PathParams`, `ParamsOf` e `CheckParams`.
- OpenAPI 3.1: `app.openapi({ info, servers, path, docs, middlewares, guards })` serve `/openapi.json`,
  gerado das rotas e dos schemas (parâmetros, body, respostas por status e content type, erros como
  `ProblemDetails`). Com `docs: true`, serve também o Swagger UI em `/docs` (versão fixada, SRI e CSP com
  nonce). `middlewares` e `guards` protegem só essas rotas. `app.openapiDocument()` devolve o documento,
  sem expor rota nenhuma.

## [0.6.0] - 2026-11-06

### Adicionado

- Cookies: `ctx.cookies`, `ctx.setCookie()` e `ctx.clearCookie()`, com `HttpOnly`, `Secure`, `SameSite=Lax` e
  `Path=/` por padrão. Nome, `path` e `domain` inválidos lançam erro (sem injeção de atributos), e as
  regras de `SameSite=None`, `Partitioned` e dos prefixos `__Host-`/`__Secure-` são conferidas.
- Middleware `csrf()`: recusa com 403 os métodos que alteram estado vindos de outra origem, com base no
  `Sec-Fetch-Site` e no `Origin`. `trustedOrigins` usa as mesmas regras do `cors()`. Com `token: true`,
  adiciona o double-submit token (cookie `__Host-csrf` e header `X-CSRF-Token`, exposto em
  `ctx.state.csrfToken`).

## [0.5.0] - 2026-11-06

### Adicionado

- `Type`, `Static` e `TSchema` do TypeBox re-exportados por `sashiko`, e `@sinclair/typebox` passou a ser
  dependência de runtime. Não é mais preciso instalá-lo à parte: `import { Type } from 'sashiko'`.
- Curinga de subdomínio nas regras de origem e de host: `cors({ origin: 'https://*.exemplo.dev' })` e
  `allowedHosts: ['*.exemplo.dev']`. Aceita só subdomínios, nunca o domínio em si nem
  `exemplo.dev.atacante.com`.

### Alterado

- **Incompatível:** nas regras de `cors({ origin })` e `allowedHosts`, uma RegExp precisa casar a string
  **inteira**, como se tivesse `^…$`. Uma regex de sufixo como `/\.exemplo\.dev$/` deixa de aceitar
  `https://preview.exemplo.dev`. **Migração:** use o curinga (`'https://*.exemplo.dev'`) ou uma regex
  completa (`/^https:\/\/[a-z0-9-]+\.exemplo\.dev$/`).
- **Incompatível:** regras inválidas falham na criação do app ou do middleware: origem sem esquema
  (`'app.exemplo.com'`), `'*'` dentro de uma lista, curinga fora da primeira posição. Antes, uma origem
  sem esquema simplesmente nunca casava.
- Strings de origem são comparadas depois de normalizar com o parser de URL (maiúsculas, porta padrão,
  barra final, IDN). `'https://App.exemplo.com:443/'` casa com `https://app.exemplo.com`.

### Segurança

- RegExp com as flags `g` ou `y` em `cors()` e `allowedHosts` alternava entre aceitar e recusar a mesma
  origem em requisições seguidas, por causa do `lastIndex`. Agora essas flags (e a `m`) são descartadas,
  sem ampliar o que é aceito.
- RegExp sem âncora em `cors()` e `allowedHosts` aceitava origens e hosts que apenas _continham_ o padrão
  (`app.exemplo.com.atacante.com`). Agora a string inteira precisa casar.

## [0.4.0] - 2026-11-06

### Adicionado

- Hooks de ciclo de vida:
  - `app.onSend()`: síncrono, antes de escrever respostas com corpo, inclusive erros e 404. Pode alterar
    headers ou o payload; se lançar, a resposta original é enviada.
  - `app.onResponse()`: depois do envio, com status e duração.
  - `app.onClose()`: em qualquer `close()`, antes do `shutdown.onShutdown`.
- `ctx.sentBody` e `ctx.sentType`: o corpo exatamente como foi enviado, depois do `await next()` num
  middleware. Permite cache com gravação, sempre com os campos já filtrados pelo schema.
- Exemplo: cache em memória em `/public/users` (`X-Cache: MISS/HIT`) e `onClose`.

### Corrigido

- Respostas JSON escreviam fora do ponto único de escrita do pipeline.

## [0.3.1] - 2026-11-06

### Adicionado

- `ctx.host`, `ctx.hostname` e `ctx.protocol`, com o host validado.
- `createApp({ trustProxy })`: `true` ou o número de proxies à frente do app. Com isso, `ctx.ip`, `ctx.host`
  e `ctx.protocol` usam os headers `X-Forwarded-*`.
- `createApp({ allowedHosts })`: lista de hosts aceitos (string ou RegExp); os demais recebem 400.

### Segurança

- Um `Host` malformado respondia 500; agora responde 400 antes de qualquer middleware.
- O path vinha do parsing da URL com o `Host` do cliente, e um request-target como `//evil.com/x` virava
  o path `/x` com host `evil.com`. Isso permitia contornar regras de proxy baseadas em path. Agora o path é
  o recebido (`//evil.com/x`), e o `ctx.url` usa só o host validado.

## [0.3.0] - 2026-11-06

### Adicionado

- Encerramento gracioso embutido: o `listen()` trata SIGINT e SIGTERM, espera as requisições em
  andamento (com prazo) e sai com código 0. Configurável em `createApp({ shutdown })` (`signals`,
  `timeoutMs`, `onShutdown`, `exit`); `shutdown: false` desliga. Um segundo sinal força a saída.
- Respostas além do JSON:
  - o tipo da resposta vem do valor retornado em rotas sem schema (string → `text/plain`,
    Buffer → `application/octet-stream`, stream);
  - `contentType` nas entradas de `response`, com um tipo ou uma lista negociada pelo `Accept`
    (q-values, curingas, `406 Not Acceptable` e `Vary: Accept`);
  - serializadores plugáveis em `createApp({ serializers })`;
  - campos não declarados são removidos em qualquer formato.
- Preset `securityHeaders: 'web'`, para quem também serve páginas.
- `ctx.status(code)` tipado: com schemas de resposta, aceita só os status declarados, e o `json()`/`send()`
  seguinte exige o corpo daquele status (`StatusContext`, `DeclaredStatus` e `BodyFor` exportados).
- `ctx.send(objeto)` envia objetos pelo pipeline, com negociação pelo `Accept`.

### Alterado

- **Incompatível:** numa rota **sem** schema de resposta, retornar uma string agora responde
  `text/plain` com o texto cru, em vez de uma string JSON. Rotas com schema JSON não mudam.

### Segurança

- `ctx.json()`, `ctx.send()` e `ctx.text()` no handler passam pelo mesmo pipeline do `return`: schema do
  status, remoção de campos não declarados e status padrão. Antes, o envio imperativo ignorava o schema
  de resposta e podia vazar campos como `password`.

### Corrigido

- O `close()` não fica mais preso esperando conexões keep-alive que ficam ociosas depois de
  responder durante o encerramento.

## [0.2.0] - 2026-11-06

### Adicionado

- Mapeamento manual depois do `mount`: `.get()`, `.post()`, `.put()`, `.patch()` e `.delete()`
  expõem um método da classe em outro path ou verbo, escolhido por um seletor checado pelo TypeScript
  (`(r) => r.getUser`). O path é relativo ao prefixo do grupo, e a rota aceita `{ middlewares, guards }`.
  Métodos sem decorator do Sashiko não podem ser expostos.
- `app.mount(x, { auto: false })` registra só as rotas manuais.
- `MountedGroup`, retornado por `app.mount()`: tem os verbos do mapeamento manual e os métodos do app
  (`mount`, `use`, `onError`, `listen`, `close`, `callback`, `inject`, `log`).

### Alterado

- **Incompatível:** `@Use` passou a se chamar `@Middlewares`, e `@UseGuards` passou a se chamar `@Guards`.
  Agora os nomes são os mesmos das opções `middlewares` e `guards`.
- **Incompatível:** `only` e `except` recebem um seletor em vez de nomes em texto:
  `only: (r) => [r.list, r.getUser]`.
- **Incompatível:** `app.mount()` retorna um `MountedGroup` em vez do app. Quem só encadeia
  `mount`/`use`/`listen` não precisa mudar nada.

## [0.1.0] - 2026-11-06

Primeira versão pública.

### Adicionado

**Rotas e composição**

- `@Router(prefix)` marca uma classe como grupo de rotas; `@Get`, `@Post`, `@Put`, `@Patch` e `@Delete`
  definem verbo e path.
- `app.mount(classeOuInstância, options)` é o ponto único de registro:
  - `prefix` monta a mesma classe sob outros prefixos;
  - `only` e `except` expõem parte dos métodos, com nomes checados pelo TypeScript;
  - `middlewares` e `guards` valem para todas as rotas do grupo.
- Dependências pelo construtor: `app.mount(new UserRoutes(repo))`, sem container de DI.
- Herança: uma subclasse herda as rotas, os middlewares e os guards da classe pai, sem alterá-la.
- `HEAD` automático para rotas `GET`; `OPTIONS` automático (204 com `Allow`); 405 com `Allow` para
  métodos não suportados.

**Schemas, validação e tipos**

- Schemas TypeBox (JSON Schema) para `params`, `query`, `headers`, `body` e `response`, no próprio verbo
  (`@Get('/:id', schemas)`) ou com `@Schema(schemas)`.
- Validação com Ajv:
  - coerção de tipos em params, query e headers, mas não no body;
  - defaults aplicados;
  - erros 400 com `details: [{ path, message }]` por campo.
- Resposta serializada pelo schema com `fast-json-stringify`, sem enviar campos não declarados.
  Com um único 2xx declarado, ele é o status padrão.
- `Context<S>` tipa `ctx.params`, `ctx.query` e `ctx.body` a partir dos schemas. Também são exportados
  os utilitários `InferSchema`, `InferParams`, `InferQuery`, `InferBody`, `InferHeaders` e `InferResponse`.
- `requireSchemas: true` exige schemas de body (POST/PUT/PATCH) e de resposta no registro.
- Query: chaves repetidas viram array, há limite de pares (`queryMaxKeys`) e chaves perigosas
  são descartadas.

**Contexto e respostas**

- `ctx.status()`, `ctx.header()`, `ctx.get()`, `ctx.json()`, `ctx.text()`, `ctx.send()` (string,
  Buffer ou stream), `ctx.redirect()` e `ctx.throw()`.
- `ctx.state`, extensível por declaration merging (`interface ContextState`), além de `ctx.id`,
  `ctx.log` e `ctx.ip`.

**Middlewares e guards**

- `app.use()`, `@Use()` e `@UseGuards()`, por classe ou por método.
- Ordem de execução: globais → `mount` → classe → método. Os guards rodam antes da validação.

**Erros**

- `HttpError` com `expose`, `cause` e `details`, e os helpers `notFound`, `badRequest`, `unauthorized`,
  `forbidden`, `internal` e `isHttpError`.
- `app.onError()` para integrar com APMs. Uma falha dentro dele não derruba o processo.

**Segurança**

- Ligado por padrão:
  - headers `nosniff`, CSP restritiva, `Referrer-Policy`, `X-Frame-Options` e
    `Cross-Origin-Resource-Policy`, configuráveis em `securityHeaders` (HSTS é opt-in);
  - limite de body, recusado já pelo `Content-Length`, com a conexão fechada;
  - timeouts do servidor;
  - erros 5xx sem detalhes internos para o cliente.
- Middleware `cors()`: origem obrigatória (string, lista, RegExp ou função), preflight 204 e
  `Vary: Origin`. Combinar `'*'` com `credentials` é recusado.
- Middleware `rateLimit()`: responde 429 com `Retry-After` e aceita outro store (`RateLimitStore`).

**Logs**

- Logger compatível com pino (`logger`, `consoleLogger()`, `logger: false`), `app.log` e
  `logRequests`.
- Request id em `ctx.id` e no header `X-Request-Id`. Um id recebido só é reaproveitado se for
  seguro, contra log injection.

**Ciclo de vida e testes**

- `await app.listen({ port, host })` e `app.close()` com encerramento gracioso.
- `app.callback()` para servidores próprios (HTTPS, http2 em modo compat).
- `app.inject()` executa requisições em memória, sem rede.

**Ferramentas**

- Mensagens de erro claras quando os decorators são usados com `experimentalDecorators` ou sem
  `Symbol.metadata`.
- Exemplo completo em `examples/app-users`, com o script `scenarios.sh`.

### Requisitos

- Node.js 22 ou superior.
- TypeScript 5.2 ou superior, com decorators padrão (TC39), sem `experimentalDecorators`.

[Não lançado]: https://github.com/code-cfernandes/flowing/compare/v0.26.1...HEAD
[0.26.1]: https://github.com/code-cfernandes/flowing/compare/v0.26.0...v0.26.1
[0.26.0]: https://github.com/code-cfernandes/flowing/compare/v0.25.0...v0.26.0
[0.25.0]: https://github.com/code-cfernandes/flowing/compare/v0.24.0...v0.25.0
[0.24.0]: https://github.com/code-cfernandes/flowing/compare/v0.23.2...v0.24.0
[0.23.2]: https://github.com/code-cfernandes/flowing/compare/v0.23.1...v0.23.2
[0.23.1]: https://github.com/code-cfernandes/flowing/compare/v0.23.0...v0.23.1
[0.23.0]: https://github.com/code-cfernandes/flowing/compare/v0.22.1...v0.23.0
[0.22.1]: https://github.com/code-cfernandes/flowing/compare/v0.22.0...v0.22.1
[0.22.0]: https://github.com/code-cfernandes/flowing/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/code-cfernandes/flowing/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/code-cfernandes/flowing/compare/v0.19.2...v0.20.0
[0.19.2]: https://github.com/code-cfernandes/flowing/compare/v0.19.1...v0.19.2
[0.5.0]: https://github.com/code-cfernandes/flowing/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/code-cfernandes/flowing/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/code-cfernandes/flowing/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/code-cfernandes/flowing/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/code-cfernandes/flowing/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/code-cfernandes/flowing/releases/tag/v0.1.0
