import type { Context } from '../core/context.ts';
import type { Middleware } from '../core/compose.ts';
import { HttpError } from '../core/errors.ts';
import { kResource } from '../core/symbols.ts';

export interface RateLimitStore {
  /** Incrementa o contador da chave e retorna o total e quando a janela reinicia (epoch ms). */
  hit(key: string, windowMs: number): { count: number; resetAt: number } | Promise<{ count: number; resetAt: number }>;
  /**
   * Libera os recursos que o próprio store criou. Opcional; o app chama no `close()`, uma vez por ciclo e por app,
   * mesmo que o store esteja em vários `rateLimit()` ou rotas. Quem implementa deve garantir:
   * - ser idempotente: chamar de novo, ou sem nenhum `hit()` antes, não lança;
   * - não ser terminal: um `hit()` posterior funciona e readquire o recurso sob demanda;
   * - só liberar o que o store criou: um cliente recebido de fora não é fechado nem recebe comandos;
   * - não zerar os contadores (o store pode ser compartilhado entre apps).
   */
  close?(): void | Promise<void>;
}

export interface RateLimitOptions {
  /** Máximo de requisições por janela. */
  max: number;
  /** Tamanho da janela em ms. Padrão: 60_000. */
  windowMs?: number;
  /** Chave de agrupamento. Padrão: IP do socket (`ctx.ip`). */
  key?: (ctx: Context) => string;
  /** Store plugável (Redis etc.). Padrão: memória local. */
  store?: RateLimitStore;
}

/** Store em memória, janela fixa. Adequado para uma única instância. */
export class MemoryRateLimitStore implements RateLimitStore {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private sweeper: NodeJS.Timeout | undefined;
  private readonly sweepEveryMs: number;

  constructor(sweepEveryMs = 60_000) {
    this.sweepEveryMs = sweepEveryMs;
  }

  hit(key: string, windowMs: number) {
    if (this.sweeper === undefined) this.startSweeper();
    const now = Date.now();
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      this.hits.set(key, entry);
    }
    entry.count++;
    return { ...entry };
  }

  /** Encerra o timer de limpeza. Os contadores são mantidos, e o próximo `hit()` recria o timer. */
  close(): void {
    clearInterval(this.sweeper);
    this.sweeper = undefined;
  }

  private startSweeper(): void {
    this.sweeper = setInterval(() => {
      const now = Date.now();
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    }, this.sweepEveryMs);
    this.sweeper.unref();
  }
}

/**
 * Rate limiting por chave (S-06). Responde 429 com `Retry-After` ao exceder.
 * Se o store tiver `close()`, o app que registrar o middleware o chama no `close()`. Envolver o middleware em
 * outra função perde essa ligação: nesse caso, registre `app.onClose(() => store.close())`.
 */
export function rateLimit(opts: RateLimitOptions): Middleware {
  const windowMs = opts.windowMs ?? 60_000;
  const store = opts.store ?? new MemoryRateLimitStore();
  const keyOf = opts.key ?? ((ctx: Context) => ctx.ip);

  const limiter: Middleware = async (ctx, next) => {
    const { count, resetAt } = await store.hit(keyOf(ctx), windowMs);
    const remaining = Math.max(0, opts.max - count);
    const resetSec = Math.max(0, Math.ceil((resetAt - Date.now()) / 1000));
    ctx.res.setHeader('RateLimit-Limit', String(opts.max));
    ctx.res.setHeader('RateLimit-Remaining', String(remaining));
    ctx.res.setHeader('RateLimit-Reset', String(resetSec));
    if (count > opts.max) {
      ctx.res.setHeader('Retry-After', String(resetSec));
      throw new HttpError(429, 'Too Many Requests', 'RATE_LIMITED');
    }
    await next();
  };
  if (typeof store.close === 'function') Object.defineProperty(limiter, kResource, { value: store });
  return limiter;
}
