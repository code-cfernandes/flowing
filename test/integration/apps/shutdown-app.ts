/** App do shutdown sob carga (F-56): roda como processo filho e conversa com o teste pelo IPC. */
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { type Context, createApp, Get, Post, Router, type RouteSchemas, type ShutdownOptions, Type } from 'flowingts';

export interface ShutdownAppConfig {
  shutdown: Pick<ShutdownOptions, 'drainDelayMs' | 'timeoutMs'>;
  /** Arquivo servido por `GET /download`. */
  downloadFile?: string;
  /** Pasta dos temporários de upload. */
  tempDir?: string;
  /** Tamanho do corpo de `GET /buffered`, enviado de uma vez. */
  bufferedBytes?: number;
}

const config = JSON.parse(process.env['FLOWING_IT_CONFIG']!) as ShutdownAppConfig;

const notify = (type: string, data: object = {}): Promise<void> =>
  new Promise((resolve, reject) => {
    process.send!({ type, ...data }, undefined, undefined, (err) => (err ? reject(err) : resolve()));
  });

// As requisições lentas só terminam quando o teste manda: nada de tempo fixo.
let release: () => void = () => {};
const released = new Promise<void>((resolve) => {
  release = resolve;
});
process.on('message', (message) => {
  if (message === 'release') release();
});
// O teste morreu ou foi interrompido: o app não pode ficar sobrando.
process.on('disconnect', () => process.exit(70));

const upload = {
  files: { file: { required: true } },
  response: { 200: Type.Object({ size: Type.Number(), sha256: Type.String() }) },
} satisfies RouteSchemas;

@Router('/')
class Routes {
  @Get('/ping') ping() {
    return { ok: true };
  }

  @Get('/slow') async slow(ctx: Context) {
    await notify('started', { path: ctx.path });
    await released;
    return { aborted: ctx.abortReason ?? null };
  }

  @Get('/hang') async hang(ctx: Context) {
    await notify('started', { path: ctx.path });
    await new Promise(() => {});
  }

  @Get('/sse') async events(ctx: Context) {
    const stream = ctx.sse();
    stream.send({ data: 'open' });
    await notify('started', { path: ctx.path });
  }

  @Get('/download') async download(ctx: Context) {
    await notify('started', { path: ctx.path });
    await ctx.sendFile(config.downloadFile!);
  }

  @Get('/buffered') async buffered(ctx: Context) {
    ctx.send(Buffer.alloc(config.bufferedBytes!, 'a'));
    await notify('started', { path: ctx.path });
  }

  @Post('/upload', upload) async upload(ctx: Context<typeof upload>) {
    const file = ctx.file('file');
    const sha256 = createHash('sha256')
      .update(await file.buffer())
      .digest('hex');
    return { size: file.size, sha256 };
  }
}

const app = createApp({
  logger: false,
  // Aqui o assunto é o prazo do shutdown: o do handler (F-54) fica desligado.
  // O keep-alive longo garante que quem fecha as conexões ociosas é o shutdown.
  timeouts: { handlerTimeout: 0, keepAliveTimeout: 60_000 },
  uploads: config.tempDir === undefined ? {} : { tempDir: config.tempDir },
  shutdown: { ...config.shutdown, onShutdown: (signal) => notify('onShutdown', { signal }) },
})
  .mount(Routes)
  .health();

// Confirma o início do upload antes de o corpo ser lido: o handler só roda com o corpo inteiro.
app.beforeBody({
  middlewares: [
    async (ctx, next) => {
      if (ctx.path === '/upload') await notify('started', { path: ctx.path });
      await next();
    },
  ],
});

const server = await app.listen(0);
await notify('listening', { port: (server.address() as AddressInfo).port });
