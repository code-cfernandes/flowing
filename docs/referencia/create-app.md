# createApp(options)

| Opção              | Padrão                | Descrição                                                                                  |
| ------------------ | --------------------- | ------------------------------------------------------------------------------------------ |
| `bodyLimit`        | `1048576`             | Tamanho máximo do body (JSON, `parsers` e `multipart()`), em bytes                         |
| `queryMaxKeys`     | `1000`                | Máximo de pares lidos da query string                                                      |
| `queryParser`      | —                     | Parser de query próprio, como o `qs`, para sintaxes aninhadas                              |
| `parsers`          | —                     | Parsers de body além do JSON; para formulários, `urlencoded()` e `multipart()`             |
| `contracts`        | `contracts.native()`  | O motor dos contratos: `contracts.standard()` para Zod, Valibot e ArkType                  |
| `requireSchemas`   | `false`               | Exige schemas de body e de resposta no registro das rotas                                  |
| `securityHeaders`  | `'api'`               | `'api'`, `'web'`, um objeto de opções, ou `false` para desligar                            |
| `serializers`      | —                     | Serializadores por content type, para responder em outros formatos                         |
| `uploads`          | 10 MB por arquivo     | Limites, pasta dos temporários e detector de conteúdo do [upload](../guia/uploads)         |
| `shutdown`         | SIGINT/SIGTERM, 10s   | `signals`, `timeoutMs`, `drainDelayMs`, `onShutdown`, `exit`; `false` desliga              |
| `protoPoisoning`   | `'error'`             | Body com `__proto__`/`constructor.prototype`: `'error'` (400) ou `'remove'`                |
| `trustProxy`       | `false`               | `true` ou o número de proxies: `ctx.ip`/`host`/`protocol` passam a usar os `X-Forwarded-*` |
| `allowedHosts`     | qualquer host válido  | Lista de hosts (string ou RegExp); os demais recebem 400                                   |
| `unreachableHosts` | `'error'`             | Rota com `host` fora do `allowedHosts`: `'error'`, `'warn'` ou `'off'`                     |
| `clientCertHeader` | —                     | Header com o certificado de cliente repassado pelo proxy (só com `trustProxy`)             |
| `formatError`      | Problem Details       | `(problem, ctx) => corpo`, para personalizar o corpo de todos os erros                     |
| `timeouts`         | 30s / 10s / 5s / 30s  | `requestTimeout`, `headersTimeout`, `keepAliveTimeout`, `handlerTimeout` (ver abaixo)      |
| `logger`           | `consoleLogger()`     | Logger compatível com pino; `false` desliga                                                |
| `logRequests`      | `false`               | Log de cada requisição concluída (`request completed`) ou cancelada (`request aborted`)    |
| `telemetry`        | —                     | O `@opentelemetry/api` da aplicação: spans e métricas HTTP                                 |
| `requestId`        | header `x-request-id` | `header`, `trustIncoming`, `generate`                                                      |

Métodos do app: `use()`, `beforeBody()`, `mount()`, `group()`, `static()`, `health()`, `openapi()`, `openapiDocument()`, `onRequest()`, `onError()`, `onSend()`, `onResponse()`, `onClose()`, `listen()`, `reloadTLS()`, `close()`, `callback()`, `inject()`, `log`. O `mount()` devolve um `MountedGroup`, com os verbos do mapeamento manual e os mesmos métodos do app, para continuar o encadeamento.

`requestTimeout`, `headersTimeout` e `keepAliveTimeout` valem nos servidores do `listen()`. O Node confere os dois primeiros a cada 30 s (`connectionsCheckingInterval`), então o corte pode acontecer até 30 s depois do prazo.

`timeouts.handlerTimeout` é o prazo, em ms, para o **handler assíncrono começar a responder**; `0` desliga. Estourado, o app loga `handler timed out`, responde 503 `HANDLER_TIMEOUT` e cancela o `ctx.signal` (`code: 'TIMEOUT'`). Refine com `@Timeout(ms)` na classe ou no método, ou com a opção `timeout` do `group()`, do `mount()` e da rota manual; vale o primeiro definido, do mais específico para o mais externo: rota manual, método, classe, `mount()`, `group()` (o interno vence), app. Aceita inteiros de `0` a `2147483647`.

**Não cobre:** leitura do body e upload, `beforeBody`, middlewares, guards, handler síncrono e respostas já iniciadas (SSE, NDJSON, `Readable`, arquivos).

**503 não significa que nada aconteceu:** o JavaScript não interrompe o handler. Um `POST` que ignora o `ctx.signal` pode gravar depois de o cliente receber o erro, e uma nova tentativa duplica a operação. Passe o `ctx.signal` adiante, configure o timeout do driver e use chave de idempotência. O prazo libera a resposta, não a conexão do banco.

`beforeBody({ middlewares, guards })` registra o que roda **antes** da leitura do body, com pelo menos uma das duas opções (veja [Antes do body](../guia/middlewares-e-guards#antes-do-body-beforebody)). Chamadas se somam na ordem.

`urlencoded({ maxFields })` é o parser nativo de `application/x-www-form-urlencoded`, desligado até ser registrado em `parsers`; `maxFields` (padrão `1000`) precisa ser um inteiro positivo, ou o app falha na criação. Veja [Formulários urlencoded](../guia/entrada#formularios-urlencoded).

`multipart()`, registrado em `'multipart/form-data'` (outro tipo de mídia falha na criação), liga a leitura de formulários só de texto nas rotas sem `files`. Não tem opções. Veja [Formulários multipart](../guia/entrada#formularios-multipart).

O body só é lido como JSON quando o `Content-Type` é `application/json` ou `application/*+json`.
