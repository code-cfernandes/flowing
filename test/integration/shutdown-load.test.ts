import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { Agent } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { ShutdownAppConfig } from './apps/shutdown-app.ts';
import { type AppProcess, startApp } from './helpers/app-process.ts';
import { get, open, read } from './helpers/load.ts';
import { isRefused, openIdleConnection } from './helpers/raw-socket.ts';
import { until, within } from './helpers/wait.ts';

/** Bem maior que os buffers de socket do loopback: a resposta não cabe neles com o cliente parado. */
const BIG = 32 * 1024 * 1024;
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

describe('F-56 · shutdown sob carga', () => {
  let dir: string;
  let downloadFile: string;
  let tempDir: string;
  const download = randomBytes(BIG);
  const apps: AppProcess[] = [];
  const agents: Agent[] = [];

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'flowing-it-shutdown-'));
    downloadFile = join(dir, 'download.bin');
    tempDir = join(dir, 'uploads');
    await mkdir(tempDir);
    await writeFile(downloadFile, download);
  });
  afterEach(async () => {
    for (const agent of agents.splice(0)) agent.destroy();
    await Promise.all(apps.splice(0).map((app) => app.stop()));
  });
  after(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const start = async (config: ShutdownAppConfig) => {
    const app = await startApp('shutdown-app', config);
    apps.push(app);
    return app;
  };
  const keepAlive = () => {
    const agent = new Agent({ keepAlive: true });
    agents.push(agent);
    return agent;
  };
  const refused = (port: number) => until(() => isRefused(port), 'new connections to be refused');

  it('SIGTERM com carga mista: termina o que começou, fecha o resto, roda onShutdown uma vez e sai com 0', async () => {
    // Prazo maior que o do teste: nada aqui pode depender do corte forçado.
    const app = await start({ shutdown: { timeoutMs: 120_000 }, downloadFile, tempDir });
    const agent = keepAlive();

    const idle = await Promise.all(Array.from({ length: 5 }, () => openIdleConnection(app.port, '/ping')));
    const slow = Array.from({ length: 20 }, () => get(app.port, '/slow', agent));
    for (const reply of slow) reply.catch(() => {});
    const streams = Array.from({ length: 3 }, () => {
      const { req, response } = open(app.port, { path: '/sse', agent });
      req.end();
      const reply = read(response);
      reply.catch(() => {});
      return reply;
    });
    const file = open(app.port, { path: '/download', agent });
    file.req.end(); // os headers chegam, e o corpo fica parado até o `read()`

    const content = randomBytes(2 * 1024 * 1024);
    const head = Buffer.from(
      '--fronteira\r\nContent-Disposition: form-data; name="file"; filename="a.bin"\r\nContent-Type: application/octet-stream\r\n\r\n',
    );
    const tail = Buffer.from('\r\n--fronteira--\r\n');
    const upload = open(app.port, {
      method: 'POST',
      path: '/upload',
      agent,
      headers: {
        'content-type': 'multipart/form-data; boundary=fronteira',
        'content-length': head.length + content.length + tail.length,
      },
    });
    upload.req.write(head);
    upload.req.write(content.subarray(0, content.length / 2));

    await app.waitFor('started', slow.length + streams.length + 2);
    await within(file.response, 'the download headers');
    app.signal('SIGTERM');

    await refused(app.port);
    await within(Promise.all(idle.map((c) => c.closed)), 'the idle keep-alive connections to close');
    // O SSE termina com as outras requisições ainda presas: não esperou o prazo.
    for (const reply of await Promise.all(streams)) {
      assert.equal(reply.status, 200);
      assert.equal(reply.body.toString(), 'data: open\n\n');
    }

    // Um de cada vez: nenhuma outra resposta termina enquanto o download ainda esvazia o socket (ver o `todo` abaixo).
    const downloaded = await read(file.response);
    assert.equal(downloaded.status, 200);
    assert.equal(downloaded.body.length, download.length);
    assert.equal(sha256(downloaded.body), sha256(download));

    upload.req.write(content.subarray(content.length / 2));
    upload.req.end(tail);
    const uploaded = await read(upload.response);
    assert.equal(uploaded.status, 200);
    assert.deepEqual(JSON.parse(uploaded.body.toString()), { size: content.length, sha256: sha256(content) });
    assert.equal(uploaded.headers.connection, 'close');

    app.send('release');
    for (const reply of await Promise.all(slow)) {
      assert.equal(reply.status, 200);
      assert.deepEqual(JSON.parse(reply.body.toString()), { aborted: null }, 'requisição comum não é cancelada');
      assert.equal(reply.headers.connection, 'close');
    }

    assert.deepEqual(await app.exit(), { code: 0, signal: null });
    assert.deepEqual(
      app.messages('onShutdown').map((m) => m['signal']),
      ['SIGTERM'],
    );
    assert.deepEqual(await readdir(tempDir), [], 'nenhum temporário de upload sobra');
  });

  it('com drainDelayMs, o /readyz responde 503 e o tráfego é atendido até o fim da espera', async () => {
    const drainDelayMs = 3000;
    const app = await start({ shutdown: { drainDelayMs, timeoutMs: 60_000 } });
    assert.equal((await get(app.port, '/readyz')).status, 200);

    const signalledAt = Date.now();
    app.signal('SIGTERM');
    await until(async () => (await get(app.port, '/readyz')).status === 503, '/readyz to answer 503');

    // Conexões novas, já em drain.
    const replies = await Promise.all(Array.from({ length: 20 }, () => get(app.port, '/ping')));
    assert.deepEqual(
      replies.map((r) => r.status),
      Array.from({ length: 20 }, () => 200),
    );
    assert.equal((await get(app.port, '/livez')).status, 200);
    const slow = get(app.port, '/slow');
    slow.catch(() => {});
    await app.waitFor('started');

    await refused(app.port);
    // Folga de 100 ms para a granularidade dos relógios.
    assert.ok(Date.now() - signalledAt >= drainDelayMs - 100, 'só para de aceitar depois da espera');
    app.send('release');
    assert.equal((await slow).status, 200);
    assert.deepEqual(await app.exit(), { code: 0, signal: null });
    assert.equal(app.messages('onShutdown').length, 1);
  });

  it('handler que não termina: as conexões são cortadas em timeoutMs, e o processo sai', async () => {
    const timeoutMs = 1500;
    const app = await start({ shutdown: { timeoutMs } });
    const hanging = Array.from({ length: 5 }, () =>
      assert.rejects(get(app.port, '/hang'), (err: NodeJS.ErrnoException) => err.code === 'ECONNRESET'),
    );
    await app.waitFor('started', hanging.length);

    const signalledAt = Date.now();
    app.signal('SIGTERM');
    await within(Promise.all(hanging), 'the hanging connections to be cut');
    assert.ok(Date.now() - signalledAt >= timeoutMs - 100, 'não corta antes do prazo');
    assert.deepEqual(await app.exit(), { code: 0, signal: null });
    assert.equal(app.messages('onShutdown').length, 1);
  });

  it('segundo sinal durante o encerramento: sai com 1 sem esperar', async () => {
    // Prazo maior que o do teste: só o segundo sinal encerra.
    const app = await start({ shutdown: { timeoutMs: 120_000 } });
    const hanging = assert.rejects(get(app.port, '/hang'));
    await app.waitFor('started');

    app.signal('SIGTERM');
    await refused(app.port);
    app.signal('SIGTERM');

    assert.deepEqual(await app.exit(), { code: 1, signal: null });
    await within(hanging, 'the hanging request to fail');
    assert.equal(app.messages('onShutdown').length, 0);
  });

  // O `res.end()` já foi chamado, mas os bytes ainda estão no processo: o `closeIdleConnections()` do Node trata a
  // conexão como ociosa e a destrói. Vale para o `server.close()` e para cada resposta que termina durante o fechamento.
  it('resposta grande já encerrada, com o cliente ainda lendo, chega inteira', { todo: 'B-16: o shutdown trunca a resposta' }, async () => {
    const app = await start({ shutdown: { timeoutMs: 30_000 }, bufferedBytes: BIG });
    const { req, response } = open(app.port, { path: '/buffered' });
    req.end();
    await app.waitFor('started');
    await within(response, 'the response headers');

    app.signal('SIGTERM');
    await refused(app.port);
    assert.equal((await read(response)).body.length, BIG);
  });
});
