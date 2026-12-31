import { randomUUID } from 'node:crypto';
import type http from 'node:http';
import { performance } from 'node:perf_hooks';
import type { AppCore } from '../app/core.ts';
import type { AppOptions } from '../app/options.ts';
import { compileChain, type Step } from '../compose.ts';
import { type BodyParser, bodyReader } from '../body-parser.ts';
import { isJsonContentType, mediaType } from '../../utils/content-type.ts';
import { buildRouteProgram } from '../registry/route-program.ts';
import { lateSendOf } from '../deadline.ts';
import { kHooks, kMultipart, kPhase, kRoute, kRouted } from '../symbols.ts';
import { parseTraceparent } from '../../utils/trace-context.ts';
import { Context } from '../context.ts';
import { ignoreConnectionHeaders, stopReceiving } from './connection.ts';
import type { FrameworkRoutes } from '../registry/framework-routes.ts';
import type { RouteRegistry } from '../registry/registry.ts';
import { problem, sendError, sendProblem } from '../response/pipeline.ts';
import type { RequestObserver } from './observer.ts';
import type { ServerLifecycle } from './server.ts';

const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/**
 * Normaliza os `parsers` do app (F-12) pelo tipo de mídia, na criação: um tipo inválido falha aqui, e não na primeira
 * requisição. O JSON é nativo (com a proteção do S-08 e o erro `INVALID_JSON`) e não pode ser substituído. O
 * `multipart()` (F-57) não entra no mapa: ele não lê antes do roteamento, só liga a leitura na rota.
 */
function compileParsers(parsers: AppOptions['parsers']): { readers: ReadonlyMap<string, BodyParser>; form: boolean } {
  const out = new Map<string, BodyParser>();
  let form = false;
  for (const [type, parser] of Object.entries(parsers ?? {})) {
    const media = mediaType(type);
    if (!/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(media)) {
      throw new Error(`[flowing] parsers: "${type}" is not a media type (use something like "application/yaml").`);
    }
    if (isJsonContentType(media)) {
      throw new Error(`[flowing] parsers: "${type}" is JSON, which the framework already parses; remove it from parsers.`);
    }
    if (typeof parser === 'object' && parser !== null && kMultipart in parser) {
      if (media !== 'multipart/form-data') {
        throw new Error(`[flowing] parsers: multipart() only works for "multipart/form-data", not "${type}".`);
      }
      form = true;
      continue;
    }
    if (typeof parser !== 'function') throw new Error(`[flowing] parsers: the parser for "${type}" must be a function.`);
    out.set(media, parser);
  }
  return { readers: out, form };
}

/**
 * HTTP/2: o cliente manda `:authority` no lugar do `Host` (F-34). Ele vira o `host` da requisição, para o
 * `allowedHosts`, os virtual hosts e o `ctx.url` valerem como no HTTP/1.1. Devolve `false` se os dois vierem com
 * valores diferentes (RFC 9113 §8.3.1).
 */
function applyAuthority(req: http.IncomingMessage): boolean {
  const authority = req.headers[':authority'];
  if (typeof authority !== 'string') return true;
  const host = req.headers.host;
  if (host !== undefined && host.toLowerCase() !== authority.toLowerCase()) return false;
  req.headers.host = authority;
  return true;
}

/**
 * Se a requisição declara um corpo que ainda não chegou por inteiro. Só no HTTP/1.x: no HTTP/2 não há header
 * `Connection`, e o corpo pendente de um stream não prende a conexão.
 */
function bodyPending(req: http.IncomingMessage): boolean {
  if (req.complete || req.httpVersionMajor !== 1) return false;
  return Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'] !== undefined;
}

/**
 * Pipeline da requisição: rastreamento, request id, validação do `Host`, headers de segurança, healthchecks,
 * etapa de `beforeBody`, leitura do body, middlewares globais, OpenAPI, roteamento, pipeline da rota e erros.
 */
export class RequestHandler {
  constructor(
    private readonly core: AppCore,
    private readonly registry: RouteRegistry,
    private readonly framework: FrameworkRoutes,
    private readonly server: ServerLifecycle,
    private readonly observer: RequestObserver,
  ) {
    const limit = core.opts.bodyLimit ?? 1024 * 1024;
    const { readers, form } = compileParsers(core.opts.parsers);
    if (form) core.formLimit = limit;
    this.readBody = bodyReader(limit, core.opts.protoPoisoning, readers);
  }

  /**
   * Listener `(req, res)` do app, para usar com qualquer servidor do Node:
   * `https.createServer(opts, app.callback())`, `http2` em modo compat, testes etc. (F-09).
   */
  callback(): (req: http.IncomingMessage, res: http.ServerResponse) => void {
    const rid = this.core.opts.requestId ?? {};
    const header = rid.header === false ? undefined : (rid.header ?? 'x-request-id').toLowerCase();
    const trust = rid.trustIncoming ?? true;
    const generate = rid.generate ?? (() => randomUUID());

    // Factory + Flyweight (F-39): a mesma configuração para todos os contextos deste listener, em vez de
    // um objeto de opções novo a cada requisição.
    const contextOptions = {
      queryMaxKeys: this.core.opts.queryMaxKeys,
      queryParser: this.core.opts.queryParser,
      contracts: this.core.contracts,
      logger: this.core.log,
      trustProxy: this.core.opts.trustProxy,
      clientCertHeader: this.core.opts.clientCertHeader,
      onSend: this.core.onSendHooks,
      ...(this.core.telemetry ? { spanIds: this.core.telemetry.spanIds } : {}),
      onStream: (ctx: Context) => {
        server.streams.add(ctx);
        ctx.res.once('close', () => server.streams.delete(ctx));
      },
    };

    const server = this.server;
    const observer = this.observer;
    // Listener compartilhado por todas as respostas (antes, uma closure por requisição).
    const onClose = () => {
      // Durante o close(), cada resposta concluída libera as conexões que ficaram ociosas.
      server.closing?.closeIdleConnections();
    };

    return (req, res) => {
      const started = observer.watching ? performance.now() : -1;
      // HTTP/2 (F-34): antes de qualquer header da aplicação. Lá não há `Connection: close`; o GOAWAY faz esse papel.
      if (req.httpVersionMajor === 2) ignoreConnectionHeaders(res, this.core.log);
      else if (server.closing) res.setHeader('Connection', 'close');
      res.on('close', onClose);
      const incoming = header ? req.headers[header] : undefined;
      // Sem X-Request-Id aceito, o traceId de um `traceparent` válido vira o id: logs e traces com a mesma chave.
      const id =
        trust && typeof incoming === 'string' && SAFE_REQUEST_ID.test(incoming)
          ? incoming
          : req.headers.traceparent
            ? (parseTraceparent(req.headers.traceparent)?.traceId ?? generate())
            : generate();
      if (header) res.setHeader(header, id);

      try {
        // Antes do Context, que lê o `host` dos headers.
        const sameAuthority = req.httpVersionMajor !== 2 || applyAuthority(req);
        const ctx = new Context(req, res, contextOptions, id);
        // Antes da validação do Host: toda requisição observada no início também é observada no fim.
        observer.start(ctx, started);
        // S-09: Host ausente, malformado ou fora da lista permitida → 400, antes de qualquer middleware.
        // Exceção: healthchecks aceitam qualquer host válido, porque sondas chegam com o IP do pod.
        const healthProbe = this.framework.health?.bypassesHostCheck(ctx.method, ctx.path) ?? false;
        if (!sameAuthority || !ctx.host || (this.core.allowedHosts && !healthProbe && !this.core.allowedHosts(ctx.hostname, ctx.host))) {
          this.core.applySecurityHeaders?.(res);
          sendProblem(ctx, problem(400, 'Invalid Host header', { code: 'INVALID_HOST' }), this.core.opts.formatError);
          return;
        }
        // Síncrono no caso comum: só uma requisição que de fato ficou assíncrona recebe o handler da barreira.
        const step = observer.run(ctx, () => this.run(ctx));
        if (step) step.then(undefined, (err: unknown) => this.fail(err, req, res, id));
      } catch (err) {
        this.fail(err, req, res, id);
      }
    };
  }

  // Última barreira (B-08): `fail` recebe o que escapar, de forma síncrona (try/catch) ou assíncrona (.then).

  private fail(err: unknown, req: http.IncomingMessage, res: http.ServerResponse, id: string): void {
    this.core.log.error({ err, reqId: id, method: req.method, url: req.url }, 'unhandled error while handling request');
    try {
      if (!res.headersSent) res.statusCode = 500;
      if (!res.writableEnded) res.end();
      // Um `end()` que já lançou deixa a resposta encerrada sem nada enviado (HTTP/2 com header proibido, F-34).
      else if (!res.headersSent) res.destroy();
    } catch (endError) {
      this.core.log.error({ err: endError, reqId: id }, 'could not send the error response; destroying it');
      res.destroy();
    }
  }

  /** Cadeia global compilada; refeita só quando `app.use()` acrescenta um middleware. */
  private globalChain: { size: number; run: (ctx: Context) => Step } | undefined;
  private preBodyChain: { size: number; run: (ctx: Context) => Step } | undefined;
  /** Requisições que já passaram pela etapa de `beforeBody`. */
  private readonly pastBeforeBody = new WeakSet<Context>();
  private readonly readBody: (ctx: Context) => Promise<void> | undefined;

  /** O pipeline completo, como uma Promise (API pública: `app.handle()`). */
  async handle(ctx: Context): Promise<void> {
    await this.run(ctx);
  }

  /**
   * O pipeline completo. Síncrono do começo ao fim quando nada é assíncrono (sem healthcheck no path, sem
   * body a ler, sem middlewares, handler síncrono); vira assíncrono só a partir da primeira Promise de verdade
   * (F-41). Erros síncronos e assíncronos terminam no mesmo `runErrorHandlers`.
   */
  run(ctx: Context): Step {
    // Antes de tudo, para valer inclusive em erros, 404 e preflight (S-04).
    this.core.applySecurityHeaders?.(ctx.res);
    try {
      // Healthchecks antes dos middlewares globais: sondas do load balancer não têm credenciais.
      const health = this.framework.health;
      if (health?.handles(ctx.method, ctx.path)) return this.catching(ctx, this.serveHealth(ctx));
      return this.catching(ctx, this.afterHealth(ctx));
    } catch (err) {
      return this.runErrorHandlers(err, ctx);
    }
  }

  /** Liga a parte assíncrona (se houver) ao tratamento de erros. */
  private catching(ctx: Context, step: Step): Step {
    return step ? step.then(undefined, (err: unknown) => this.runErrorHandlers(err, ctx)) : undefined;
  }

  private async serveHealth(ctx: Context): Promise<void> {
    if (await this.framework.health!.serve(ctx, this.server.draining || this.server.closing !== undefined)) return;
    await this.afterHealth(ctx);
  }

  private afterHealth(ctx: Context): Step {
    // Sem `app.beforeBody()`, só esta comparação: nenhuma Promise nem closure por requisição (F-41, F-53).
    if (this.core.beforeBody.length === 0) return this.readThenGlobals(ctx);
    return this.guarded(ctx);
  }

  /**
   * A etapa de `app.beforeBody()` (F-53), com a leitura do body como fim da cadeia. Num método separado para as
   * closures não capturarem o `ctx` no caminho sem `beforeBody`.
   */
  private guarded(ctx: Context): Step {
    ctx[kPhase] = 'middleware';
    return this.beforeBodyChain()(ctx)!.then(
      () => this.checkRouted(ctx),
      (err: unknown) => this.refuse(err, ctx),
    );
  }

  /**
   * Erro da cadeia de `beforeBody`. Se a própria etapa recusou (a leitura do body nem começou) com o corpo ainda
   * chegando, fecha a conexão em vez de esperar por ele, como no 413 (B-12). Antes dos `onError`, que ainda podem
   * trocar o header.
   */
  private async refuse(err: unknown, ctx: Context): Promise<never> {
    if (!this.pastBeforeBody.has(ctx) && bodyPending(ctx.req)) {
      // Uma recusa imediata chega aqui antes de o parser do Node entregar um corpo que veio no mesmo pacote dos
      // headers: uma volta no event loop separa esse corpo (mantém o keep-alive) do que ainda está a caminho.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!ctx.res.headersSent && bodyPending(ctx.req)) stopReceiving(ctx);
    }
    throw err;
  }

  /** Cadeia de `beforeBody` compilada; refeita só quando `app.beforeBody()` acrescenta um middleware. */
  private beforeBodyChain(): (ctx: Context) => Step {
    const mws = this.core.beforeBody;
    if (this.preBodyChain?.size !== mws.length) {
      // Um middleware que respondeu e ainda assim chamou next(): o body não é lido e a rota não roda.
      const terminal = (ctx: Context) => {
        this.pastBeforeBody.add(ctx);
        return ctx.sent ? undefined : this.readThenGlobals(ctx);
      };
      this.preBodyChain = { size: mws.length, run: compileChain([...mws], terminal) };
    }
    return this.preBodyChain.run;
  }

  private readThenGlobals(ctx: Context): Step {
    // O body chega lido aos middlewares globais (invariante 5), sem uma camada de middleware para isso.
    // Em `beforeBody`, antes daqui, `ctx.body` é `undefined` e nenhum byte do corpo foi consumido.
    ctx[kPhase] = 'validation';
    const reading = this.readBody(ctx);
    if (reading) return reading.then(() => this.afterBody(ctx));
    return this.afterBody(ctx);
  }

  private afterBody(ctx: Context): Step {
    ctx[kPhase] = 'middleware';
    const step = this.chain()(ctx);
    if (step) return step.then(() => this.checkRouted(ctx));
    return this.checkRouted(ctx);
  }

  /**
   * Um middleware global que não chama next() e não responde: a rota não roda (antes, rodava mesmo assim).
   * Para a requisição não ficar sem resposta, 404, como no Koa.
   */
  private checkRouted(ctx: Context): Step {
    if (!ctx[kRouted] && !ctx.sent) {
      ctx.log.warn({ method: ctx.method, path: ctx.path }, 'a global middleware neither called next() nor sent a response');
      sendProblem(ctx, problem(404, undefined, { code: 'NOT_FOUND' }), this.core.opts.formatError);
      return undefined;
    }
    return ctx.abortReason === 'TIMEOUT' ? this.answerTimeout(ctx) : undefined;
  }

  /**
   * A cadeia terminou depois do prazo (F-54): um middleware tratou o erro. Se nada foi enviado (nem está sendo, por um
   * `sendFile()` esperado), o 503 sai aqui, para a requisição não ficar pendurada.
   */
  private answerTimeout(ctx: Context): Step {
    const answer = (): void => {
      if (ctx.sent || ctx.res.headersSent) return;
      sendProblem(ctx, problem(503, 'Handler timed out', { code: 'HANDLER_TIMEOUT' }), this.core.opts.formatError);
      ctx.log.warn({ method: ctx.method, path: ctx.path }, 'a middleware handled the handler timeout but sent no response');
    };
    const sending = lateSendOf(ctx);
    if (sending) return sending.then(answer, answer);
    answer();
    return undefined;
  }

  /**
   * Cadeia global (Chain of Responsibility pré-compilada): os middlewares de `app.use()` envolvem o
   * roteamento e a rota, como no Koa. Um `await next()` num middleware global inclui o handler.
   */
  private chain(): (ctx: Context) => Step {
    const mws = this.core.middlewares;
    if (this.globalChain?.size !== mws.length) {
      this.globalChain = { size: mws.length, run: compileChain([...mws], (ctx) => this.route(ctx)) };
    }
    return this.globalChain.run;
  }

  /** Fim da cadeia global: OpenAPI, roteamento, 404/405 e o programa da rota. */
  private route(ctx: Context): Step {
    ctx[kRouted] = true;
    if (ctx.sent) return undefined;
    // Só cria a Promise do OpenAPI se ele estiver configurado (F-41).
    if (this.framework.openapi) {
      return this.framework.serveOpenAPI(ctx).then((served) => (served ? undefined : this.dispatch(ctx)));
    }
    return this.dispatch(ctx);
  }

  /** Roteamento, 404/405 e o programa da rota. */
  private dispatch(ctx: Context): Step {
    // F-35: hosts não diferenciam maiúsculas; as regras já são compiladas em minúsculas.
    const hostname = ctx.hostname.toLowerCase();
    const match = this.registry.router.find(ctx.method, ctx.path, hostname);
    if (!match) {
      const allowed = this.registry.router.allowedMethods(ctx.path, hostname);
      if (allowed.length > 0) {
        ctx.res.setHeader('Allow', allowed.join(', '));
        // F-08: OPTIONS automático para qualquer path com rotas.
        if (ctx.method === 'OPTIONS') return void ctx.status(204).res.end();
        return void sendProblem(
          ctx,
          problem(405, undefined, { code: 'METHOD_NOT_ALLOWED', details: { allowed } }),
          this.core.opts.formatError,
        );
      }
      return void sendProblem(ctx, problem(404, undefined, { code: 'NOT_FOUND' }), this.core.opts.formatError);
    }
    ctx.params = match.params;
    const info = match.route.info;
    if (info) {
      ctx[kRoute] = info;
      this.observer.routed(ctx, info);
    }
    // O programa é montado no commit do registro; o fallback cobre rotas registradas por fora dele.
    const { serializers, uploads, opts, formLimit } = this.core;
    const run = (match.route.run ??= buildRouteProgram(match.route, serializers, uploads, opts.timeouts?.handlerTimeout, formLimit));
    return run(ctx);
  }

  /**
   * Executa os `onError` do usuário. Se um deles lançar, o erro é logado e seguimos
   * para a resposta padrão com o erro **original** — nunca deixamos a Promise rejeitar (B-08).
   */
  private async runErrorHandlers(err: unknown, ctx: Context): Promise<void> {
    this.observer.failed(ctx, err);
    // Os da rota primeiro, do mais específico para o mais externo (F-43); depois os do app.
    const scoped = ctx.route?.[kHooks]?.onError;
    for (const h of scoped ? [...scoped, ...this.core.errorHandlers] : this.core.errorHandlers) {
      try {
        await h(err, ctx, ctx[kPhase]);
      } catch (handlerErr) {
        ctx.log.error({ err: handlerErr, method: ctx.method, path: ctx.path }, 'onError handler failed');
        break;
      }
      if (ctx.res.writableEnded) return;
    }
    sendError(ctx, err, this.core.opts.formatError);
  }
}
