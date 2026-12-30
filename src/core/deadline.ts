// Prazo de execução do handler (F-54).
import { Readable } from 'node:stream';
import type { Step } from './compose.ts';
import type { Context } from './context.ts';
import { HttpError } from './errors.ts';
import { kAbort, kPendingSend } from './symbols.ts';

/** Prazo padrão do handler, em milissegundos. */
export const DEFAULT_HANDLER_TIMEOUT = 30_000;

/** Acima disso, o `setTimeout` do Node usa 1 ms. */
const MAX_TIMEOUT = 2_147_483_647;

/** Valida um prazo na configuração; `undefined` significa "não definido aqui". */
export function checkTimeout(value: unknown, where: string): void {
  if (value === undefined) return;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_TIMEOUT) return;
  throw new Error(`[flowing] ${where}: invalid timeout ${String(value)}; use an integer from 0 (disabled) to ${MAX_TIMEOUT} ms.`);
}

/** A requisição cujo `ctx.signal` está sendo cancelado pelo prazo, enquanto os listeners de `abort` rodam. */
let cancelling: Context | undefined;

/**
 * `true` durante os listeners de `abort` do prazo, que rodam de forma síncrona: ali o `ctx.sent` é `true`, para um
 * `ctx.json()` num listener não responder no lugar do 503.
 */
export function isCancelling(ctx: Context): boolean {
  return cancelling === ctx;
}

/** `sendFile()` pedidos depois do prazo que de fato começaram (alguém os esperou). */
const lateSends = new WeakMap<Context, Promise<void>>();

export function trackLateSend(ctx: Context, send: Promise<void>): Promise<void> {
  lateSends.set(ctx, send);
  return send;
}

export function lateSendOf(ctx: Context): Promise<void> | undefined {
  return lateSends.get(ctx);
}

const noop = (): void => {};

/** O logger é do usuário: fora de uma requisição (timer), um erro dele derrubaria o processo. */
function safeLog(write: () => void): void {
  try {
    write();
  } catch {
    // Sem onde registrar a falha do próprio logger.
  }
}

/**
 * Libera o que um resultado tardio segura: destrói o `Readable`, cancela o `ReadableStream` e encerra o async
 * iterable. O que já está sendo consumido (a resposta em andamento) não é tocado.
 */
export function discardLate(ctx: Context, value: unknown): void {
  try {
    if (value instanceof Readable) {
      if (value.readableFlowing !== null) return;
      value.on('error', noop);
      value.destroy();
      return;
    }
    if (ctx.streamingResponse || typeof value !== 'object' || value === null) return;
    if (value instanceof ReadableStream) {
      value.cancel().catch(noop);
      return;
    }
    if (Symbol.asyncIterator in value) {
      const iterator = (value as AsyncIterable<unknown>)[Symbol.asyncIterator]();
      Promise.resolve(iterator.return?.()).catch(noop);
    }
  } catch (err) {
    safeLog(() => ctx.log.debug({ err }, 'failed to discard a late handler result'));
  }
}

/**
 * Espera o handler assíncrono por até `ms`. Estourado o prazo sem a resposta ter começado, rejeita com 503 e cancela o
 * `ctx.signal`; o que o handler fizer depois é descartado. Fica fora do `route-program.ts` para o caminho síncrono não
 * alocar as closures (F-41).
 */
export function runWithDeadline(
  ctx: Context,
  work: Promise<unknown>,
  ms: number,
  finish: (ctx: Context, result: unknown) => Step,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let expired = false;
    // Sem `unref()`: no `inject()` não há servidor segurando o processo, e a requisição ficaria sem resposta.
    const timer = setTimeout(() => {
      if (ctx.sent || ctx.res.headersSent) return; // resposta iniciada: sem prazo
      expired = true;
      safeLog(() => ctx.log.error({ method: ctx.method, route: ctx.route?.path, timeoutMs: ms }, 'handler timed out'));
      // Um sendFile() sem await ficaria sem quem tratasse a rejeição.
      ctx[kPendingSend]?.catch(() => {});
      reject(new HttpError(503, 'Handler timed out', 'HANDLER_TIMEOUT', { expose: true }));
      cancelling = ctx;
      try {
        ctx[kAbort]('TIMEOUT'); // depois do reject: o AbortError do handler não pode vencer
      } finally {
        cancelling = undefined;
      }
    }, ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        if (expired) return discardLate(ctx, value); // resultado tardio: descartado
        // O `finish` entra aqui, e não num `.then` a mais, para não criar outra Promise por requisição.
        try {
          resolve(finish(ctx, value));
        } catch (err) {
          reject(err);
        }
      },
      (err: unknown) => {
        clearTimeout(timer);
        if (expired) safeLog(() => ctx.log.debug({ err }, 'handler rejected after its timeout'));
        else reject(err);
      },
    );
  });
}

/**
 * Uma Promise que só começa o trabalho quando alguém a espera (`await`, `return`, `.then`). Usada pelo `ctx.sendFile()`
 * depois do prazo: sem `await`, o arquivo não é enviado; o `onError`, que o espera, continua podendo enviar.
 */
export function onDemand(start: () => Promise<void>): Promise<void> {
  let started: Promise<void> | undefined;
  const run = (): Promise<void> => (started ??= start());
  return {
    // biome-ignore lint/suspicious/noThenProperty: o objeto é uma Promise preguiçosa de propósito.
    then: (onFulfilled, onRejected) => run().then(onFulfilled, onRejected),
    catch: (onRejected) => run().catch(onRejected),
    finally: (onFinally) => run().finally(onFinally),
    [Symbol.toStringTag]: 'Promise',
  };
}
