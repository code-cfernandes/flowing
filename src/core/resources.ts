import type { AppCore } from './app/core.ts';
import type { Middleware } from './compose.ts';
import { kResource } from './symbols.ts';

/** @internal Algo que o app fecha junto com ele. */
export interface Closable {
  close(): void | Promise<void>;
}

/**
 * @internal Liga ao `onClose` os recursos marcados nos middlewares registrados (S-13): um hook por recurso e por
 * app, na ordem de registro. Só roda no registro, nunca por requisição.
 */
export function trackResources(core: AppCore, middlewares: readonly Middleware[]): void {
  for (const mw of middlewares) {
    const resource = (mw as Middleware & { [kResource]?: Closable })[kResource];
    if (!resource || core.resources.has(resource)) continue;
    core.resources.add(resource);
    core.onCloseHooks.push(() => resource.close());
  }
}
