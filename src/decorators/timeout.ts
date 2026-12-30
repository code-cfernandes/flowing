import { checkTimeout } from '../core/deadline.ts';
import { getOrCreateMethod, metadataFor } from '../core/metadata.ts';

/** Alvos que já receberam `@Timeout`. A metadata herdada é um clone, então a subclasse pode redefinir o prazo. */
const declared = new WeakSet<object>();

/**
 * Prazo de execução do handler, em milissegundos (F-54), para todas as rotas da classe ou para um método; `0` desliga.
 * Estourado o prazo antes de a resposta começar, o cliente recebe 503 `HANDLER_TIMEOUT` e o `ctx.signal` é cancelado.
 * O trabalho que ignora o signal continua: o 503 não desfaz efeitos.
 *
 * ```ts
 * @Timeout(5_000)
 * @Router('/reports')
 * class Reports {
 *   @Timeout(120_000) @Get('/annual') annual(ctx: Context) {}
 * }
 * ```
 */
export function Timeout(ms: number) {
  return (_value: unknown, context: ClassDecoratorContext | ClassMethodDecoratorContext): void => {
    const meta = metadataFor(context, 'Timeout');
    const target = context.kind === 'class' ? meta : getOrCreateMethod(meta, context.name);
    const where = `@Timeout on ${String(context.name)}`;
    checkTimeout(ms, where);
    if (declared.has(target)) throw new Error(`[flowing] ${where}: declared twice on the same target; keep only one.`);
    declared.add(target);
    target.timeout = ms;
  };
}
