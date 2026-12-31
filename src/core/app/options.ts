import type { UploadsOptions } from '../uploads/types.ts';
import type { AbortCode, ErrorPhase } from '../abort.ts';
import type { TelemetryApi } from '../telemetry.ts';
import type { Context } from '../context.ts';
import type { RouteInfo } from '../route-table.ts';
import type { ErrorFormatter } from '../errors.ts';
import type { Logger } from '../logger.ts';
import type { Serializer } from '../response/pipeline.ts';
import type { ShutdownOptions } from '../shutdown.ts';
import type { TlsOptions } from '../../server/tls.ts';
import type { ProtoPoisoning } from '../../utils/safe-json.ts';
import type { SecurityHeadersOptions, SecurityPreset } from '../../middlewares/security-headers.ts';
import type { QueryParser } from '../../utils/query.ts';
import type { BodyParser } from '../body-parser.ts';
import type { MultipartParser } from '../multipart.ts';
import type { Contracts } from '../contracts.ts';
import type { Middleware } from '../compose.ts';
import type { Guard } from '../guard.ts';

/**
 * Tratamento de erros (F-04). `phase` diz em que etapa a requisição estava: `middleware`, `guard`,
 * `validation` (inclui a leitura do body), `handler` ou `response`.
 */
export type OnErrorHook = (err: unknown, ctx: Context, phase: ErrorPhase) => void | Promise<void>;

/** Como a requisição terminou, no `onResponse` (F-04, F-38). */
export interface ResponseInfo {
  /** Status enviado (num cancelamento, o que estava definido quando a conexão caiu). */
  status: number;
  /** Duração total em milissegundos, até o fim da resposta ou o cancelamento. */
  ms: number;
  /** `completed`, `aborted` (cancelada antes do fim) ou `error` (respondida com 5xx). */
  outcome: 'completed' | 'aborted' | 'error';
  /** Por que foi cancelada, quando `outcome` é `aborted`. */
  abortReason?: AbortCode;
  /**
   * Milissegundos até os headers saírem. Em SSE e NDJSON, é a latência real; `ms` mede a conexão inteira.
   * Medido nos servidores do `listen()` e no `inject()`; ausente num servidor próprio (`callback()`).
   */
  ttfbMs?: number;
  /** Resposta em stream: SSE, NDJSON, `Readable` ou arquivo. */
  streaming: boolean;
  /** A rota que atendeu; ausente em 404, 405, healthcheck e OpenAPI. */
  route?: RouteInfo;
  /** O erro lançado, quando a resposta veio do tratamento de erros. */
  error?: unknown;
  /** A etapa em que o erro chegou (a mesma do 3º argumento do `onError`). */
  errorPhase?: ErrorPhase;
}

/**
 * Depois que a requisição termina (F-04). Roda **exatamente uma vez** por requisição, em todos os caminhos:
 * sucesso, erro, 404/405, `Host` inválido, cancelamento pelo cliente, shutdown, streams e `inject()`.
 */
export type OnResponseHook = (ctx: Context, info: ResponseInfo) => void | Promise<void>;
/**
 * No início de cada requisição, antes da validação do `Host` e de qualquer middleware (F-38). É síncrono:
 * uma Promise devolvida não é esperada. Erros são logados e não interrompem a requisição.
 */
export type OnRequestHook = (ctx: Context) => void;
/** No `close()` do app (F-04). */
export type OnCloseHook = () => void | Promise<void>;

/**
 * A etapa de `app.beforeBody()` (F-53): roda antes da leitura do body, com `ctx.body` ainda `undefined`, para recusar
 * sem pagar pelo corpo. Também roda antes do roteamento (sem `ctx.route` nem `ctx.params`), então vale para todas as
 * rotas. Numa chamada, os `middlewares` rodam antes dos `guards`.
 */
export interface BeforeBodyOptions {
  middlewares?: readonly Middleware[];
  guards?: readonly Guard[];
}

export interface ListenOptions {
  /** Padrão: 3000. Use 0 para uma porta livre aleatória. */
  port?: number;
  /** Padrão: `127.0.0.1`. Use `0.0.0.0` para aceitar conexões externas (ex.: em containers). */
  host?: string;
  /**
   * Sobe em HTTPS, com os mesmos timeouts, encerramento gracioso e `close()` do HTTP. Atrás de um
   * proxy que termina o TLS (Caddy, Nginx, load balancer), não use: fique em HTTP com `trustProxy`.
   */
  tls?: TlsOptions;
}

export interface ServerTimeouts {
  /** Tempo máximo para receber a requisição inteira. Padrão: 30s. */
  requestTimeout?: number;
  /** Tempo máximo para receber os headers (mitiga Slowloris). Padrão: 10s. */
  headersTimeout?: number;
  /** Tempo de conexão keep-alive ociosa. Padrão: 5s. */
  keepAliveTimeout?: number;
  /**
   * Prazo para o handler assíncrono começar a responder (F-54). Padrão: 30s; `0` desliga. Estourado, o cliente recebe
   * 503 `HANDLER_TIMEOUT` e o `ctx.signal` é cancelado. Refine por rota com `@Timeout`, `mount()` ou `group()`.
   */
  handlerTimeout?: number;
}

export interface AppOptions {
  /**
   * OpenTelemetry nativo (F-38): passe o `@opentelemetry/api` que a aplicação usa (`import * as otel`).
   * Enriquece o span da auto-instrumentação HTTP (ou cria o span SERVER, se não houver), com o template da
   * rota e os erros com a fase, e gera as métricas HTTP. Sem esta opção, nada é carregado.
   */
  telemetry?: TelemetryApi;
  /** Tamanho máximo do body JSON em bytes. Padrão: 1 MiB. */
  bodyLimit?: number;
  /**
   * Headers de segurança aplicados a toda resposta (S-04). Padrão: `'api'`.
   * `'web'` libera recursos do próprio site (CSP `'self'`) para quem serve páginas; `false` desliga.
   */
  securityHeaders?: SecurityHeadersOptions | SecurityPreset | false;
  /**
   * Serializadores por content type, para responder em outros formatos (F-31):
   * `{ 'application/yaml': (data) => YAML.stringify(data) }`. JSON e valores crus já são nativos.
   */
  serializers?: Record<string, Serializer>;
  /** Upload de arquivos (F-46): limites globais, pasta dos temporários e detector de conteúdo. */
  uploads?: UploadsOptions;
  /** Timeouts do servidor HTTP (S-06). */
  timeouts?: ServerTimeouts;
  /**
   * Modo estrito (S-07): exige schema de `body` em POST/PUT/PATCH e schema de `response`
   * em toda rota, falhando no `app.mount()`. Padrão: `false`.
   */
  requireSchemas?: boolean;
  /**
   * Body JSON com `__proto__` ou `constructor.prototype` (S-08): `'error'` responde 400
   * (`PROTO_POISONING`); `'remove'` descarta as chaves e segue. Padrão: `'error'`.
   */
  protoPoisoning?: ProtoPoisoning;
  /** Máximo de pares chave/valor lidos da query string. Padrão: 1000 (S-06). */
  queryMaxKeys?: number;
  /**
   * Parser de query próprio (F-26), para sintaxes aninhadas como `?filter[status]=ativo`:
   * `createApp({ queryParser: (raw) => qs.parse(raw, { depth: 3, arrayLimit: 50, parameterLimit: 1000 }) })`.
   * O retorno passa pelo filtro de chaves perigosas; se o parser lançar, a resposta é 400. Os limites ficam com o
   * parser: o `queryMaxKeys` vale só para o padrão.
   */
  queryParser?: QueryParser;
  /**
   * O motor dos contratos das rotas (F-27), um para o app inteiro. Sem a opção, `contracts.native()` (schemas
   * TypeBox). Para Zod, Valibot ou ArkType: `contracts.standard()`. Um schema de outro motor é recusado no registro.
   */
  contracts?: Contracts;
  /**
   * Parsers de body por tipo de mídia (F-12), além do JSON nativo:
   * `createApp({ parsers: { 'application/yaml': (raw) => YAML.parse(raw.toString('utf8')) } })`.
   * Para formulários, use os nativos: `{ 'application/x-www-form-urlencoded': urlencoded() }` (F-52) e, para
   * `multipart/form-data` só de texto, `{ 'multipart/form-data': multipart() }` (F-57), lido na rota.
   * O `bodyLimit` e a proteção contra prototype pollution valem para todos, e o contrato da rota valida o resultado.
   * Atenção: tipos que o navegador envia sem preflight (`application/x-www-form-urlencoded`, `multipart/form-data`,
   * `text/plain`) abrem espaço para CSRF; use o `csrf()` em rotas com sessão por cookie.
   */
  parsers?: Readonly<Record<string, BodyParser | MultipartParser>>;
  /** Logger compatível com pino. Padrão: `consoleLogger()`; `false` desliga (F-06). */
  logger?: Logger | false;
  /** Loga cada requisição concluída (método, path, status, duração) em nível `info`. Padrão: `false`. */
  logRequests?: boolean;
  /** Request id (F-06). */
  requestId?: RequestIdOptions;
  /**
   * Encerramento gracioso nos sinais do processo, ativado pelo `listen()` (F-07).
   * Ligado por padrão (SIGINT/SIGTERM, 10s); `false` desliga.
   */
  shutdown?: ShutdownOptions | false;
  /**
   * Confia nos headers `X-Forwarded-For`, `-Host` e `-Proto` para `ctx.ip`, `ctx.host` e `ctx.protocol`
   * (S-09). Padrão: `false`. Use `true` para confiar em toda a cadeia, ou o número de proxies à frente
   * do app (ex.: `1` para um load balancer). Só ligue atrás de um proxy que reescreve esses headers.
   */
  trustProxy?: boolean | number;
  /**
   * Nome do header em que um proxy repassa o certificado de cliente (mTLS, F-36), em PEM URL-encoded
   * (ex.: `'x-client-cert'`, nginx `$ssl_client_escaped_cert`). Só é lido com `trustProxy` ativo; padrão:
   * desligado. O proxy precisa **remover** esse header quando vier do cliente.
   */
  clientCertHeader?: string;
  /**
   * Hosts aceitos (S-09). Requisições com outro `Host` (ou `X-Forwarded-Host` confiável) recebem 400.
   * Protege contra host header injection e DNS rebinding. Padrão: qualquer host válido.
   * - `'api.exemplo.com'` casa com o hostname (qualquer porta); `'api.exemplo.com:8443'` exige a porta;
   * - `'*.exemplo.dev'` aceita só subdomínios;
   * - uma RegExp precisa casar o hostname **inteiro** (como se tivesse `^…$`).
   */
  allowedHosts?: readonly (string | RegExp)[];
  /**
   * Rotas com `host` (virtual hosts) fora do `allowedHosts` nunca são alcançadas (F-35). `'error'` (padrão)
   * falha no registro; `'warn'` só registra um aviso no log; `'off'` não confere.
   */
  unreachableHosts?: 'error' | 'warn' | 'off';
  /**
   * Personaliza o corpo de todos os erros do framework e dos `HttpError` (F-15). Padrão: Problem
   * Details (RFC 9457) em `application/problem+json`. O retorno é enviado como `application/json`.
   */
  formatError?: ErrorFormatter;
}

export interface RequestIdOptions {
  /** Header lido da requisição e devolvido na resposta. Padrão: `x-request-id`. `false` não envia. */
  header?: string | false;
  /**
   * Reaproveita o id recebido no header (útil atrás de um gateway). Padrão: `true`.
   * O valor só é aceito se tiver até 128 caracteres de `[A-Za-z0-9._:-]`, para evitar log injection.
   */
  trustIncoming?: boolean;
  /** Gerador de ids. Padrão: `crypto.randomUUID()`. */
  generate?: () => string;
}
