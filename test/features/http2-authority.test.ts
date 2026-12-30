import assert from 'node:assert/strict';
import http from 'node:http';
import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { type Context, createApp, Get, Router } from 'flowingts';

@Router('/')
class Echo {
  @Get('/host') host(ctx: Context) {
    return { host: ctx.host, hostname: ctx.hostname, url: ctx.url.href };
  }
}

@Router('/')
class Admin {
  @Get('/area') area() {
    return { from: 'admin' };
  }
}

describe('F-34 · `:authority` no HTTP/2, com app.callback()', () => {
  const app = createApp({ logger: false, allowedHosts: ['api.exemplo.com', 'admin.exemplo.com'] })
    .mount(Echo)
    .mount(Admin, { host: 'admin.exemplo.com' });
  const listener = app.callback();
  const h2 = http2.createServer(listener as unknown as (req: http2.Http2ServerRequest, res: http2.Http2ServerResponse) => void);
  const h1 = http.createServer(listener);
  let client: http2.ClientHttp2Session;

  before(async () => {
    await new Promise<void>((resolve) => h2.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => h1.listen(0, '127.0.0.1', resolve));
    client = http2.connect(`http://127.0.0.1:${(h2.address() as AddressInfo).port}`);
  });

  after(async () => {
    client.close();
    await new Promise((resolve) => h2.close(resolve));
    await new Promise((resolve) => h1.close(resolve));
  });

  const get = (path: string, headers: http2.OutgoingHttpHeaders) =>
    new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const stream = client.request({ ':path': path, ...headers });
      let status = 0;
      let data = '';
      stream.setEncoding('utf8');
      stream.on('response', (h) => {
        status = h[':status'] ?? 0;
      });
      stream.on('data', (chunk) => {
        data += chunk;
      });
      stream.on('end', () => resolve({ status, body: JSON.parse(data) }));
      stream.on('error', reject);
      stream.end();
    });

  it('`:authority` vira ctx.host, ctx.hostname e ctx.url', async () => {
    const res = await get('/host', { ':authority': 'api.exemplo.com:8443' });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, {
      host: 'api.exemplo.com:8443',
      hostname: 'api.exemplo.com',
      url: 'http://api.exemplo.com:8443/host',
    });
  });

  it('só com `Host`, sem `:authority`, continua valendo o `Host`', async () => {
    const res = await get('/host', { host: 'api.exemplo.com' });
    assert.equal(res.status, 200);
    assert.equal(res.body.host, 'api.exemplo.com');
  });

  it('allowedHosts é aplicado ao `:authority`', async () => {
    const res = await get('/host', { ':authority': 'evil.com' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_HOST');
  });

  it('virtual host é escolhido pelo `:authority`', async () => {
    assert.deepEqual((await get('/area', { ':authority': 'admin.exemplo.com' })).body, { from: 'admin' });
    assert.equal((await get('/area', { ':authority': 'api.exemplo.com' })).status, 404);
  });

  it('`Host` igual ao `:authority`, sem diferenciar maiúsculas, é aceito', async () => {
    const res = await get('/host', { ':authority': 'api.exemplo.com', host: 'API.exemplo.com' });
    assert.equal(res.status, 200);
  });

  it('`Host` diferente do `:authority` responde 400, mesmo com os dois permitidos', async () => {
    const res = await get('/area', { ':authority': 'api.exemplo.com', host: 'admin.exemplo.com' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_HOST');
  });

  it('`:authority` inválido responde 400', async () => {
    // O Node já recusa espaço e `@` no próprio stream; `_` chega ao app.
    const res = await get('/host', { ':authority': 'api_exemplo.com' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'INVALID_HOST');
  });

  it('HTTP/1.1 no mesmo listener continua lendo o `Host`', async () => {
    const { port } = h1.address() as AddressInfo;
    const body = await new Promise<string>((resolve, reject) => {
      http
        .get({ port, host: '127.0.0.1', path: '/host', headers: { host: 'api.exemplo.com' } }, (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => resolve(data));
        })
        .on('error', reject);
    });
    assert.equal(JSON.parse(body).host, 'api.exemplo.com');
  });
});
