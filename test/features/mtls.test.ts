import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import { type ClientCertificate, Context, createApp, Get, type Logger, Router } from 'flowingts';

const fx = (dir: string, name: string) => readFileSync(new URL(`../fixtures/${dir}/${name}`, import.meta.url));
const server = { key: fx('tls', 'default.key'), cert: fx('tls', 'default.crt') };
const trustedCa = fx('mtls', 'test-ca.crt');
const otherCa = fx('mtls', 'other-ca.crt');
const clientPem = fx('mtls', 'client.crt').toString();
const client = { key: fx('mtls', 'client.key'), cert: fx('mtls', 'client.crt') };
const intruder = { key: fx('mtls', 'intruder.key'), cert: fx('mtls', 'intruder.crt') };
const client2 = { key: fx('mtls', 'client2.key'), cert: fx('mtls', 'client2.crt') };

@Router('/')
class Who {
  @Get('/') who(ctx: Context) {
    return { cert: ctx.clientCertificate ?? null };
  }
  @Get('/lazy') lazy() {
    return { ok: true };
  }
}

interface Reply {
  status: number;
  cert: (Omit<ClientCertificate, 'validFrom' | 'validTo'> & { validFrom: string; validTo: string }) | null;
}

const portOf = (s: { address(): unknown }) => (s.address() as AddressInfo).port;

function request(port: number, mtls?: { key: Buffer; cert: Buffer }): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: '127.0.0.1', port, path: '/', servername: 'localhost', ca: [server.cert], agent: false, ...mtls },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode!, cert: JSON.parse(body).cert }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

const make = () => createApp({ logger: false, shutdown: false }).mount(Who);

describe('mTLS: certificado do cliente (F-36)', () => {
  it('certificado válido da clientCa: authorized, subject, issuer e fingerprint no formato do Node', async () => {
    const app = make();
    const srv = await app.listen({ port: 0, tls: { ...server, requestCert: true, clientCa: trustedCa } });
    try {
      const { status, cert } = await request(portOf(srv), client);
      assert.equal(status, 200);
      assert.ok(cert);
      assert.equal(cert.source, 'tls');
      assert.equal(cert.authorized, true);
      assert.equal(cert.authorizationError, undefined);
      assert.deepEqual(cert.subject, { CN: 'svc-billing', O: 'Acme' });
      assert.deepEqual(cert.issuer, { CN: 'test CA' });
      assert.match(cert.fingerprint256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
      assert.ok(cert.serialNumber.length > 0);
      assert.ok(new Date(cert.validTo).getTime() > Date.now());
    } finally {
      await app.close();
    }
  });

  it('certificado de outra CA é recusado no handshake (rejectUnauthorized padrão true)', async () => {
    const app = make();
    const srv = await app.listen({ port: 0, tls: { ...server, requestCert: true, clientCa: trustedCa } });
    try {
      await assert.rejects(request(portOf(srv), intruder));
    } finally {
      await app.close();
    }
  });

  it('sem certificado é recusado (padrão)', async () => {
    const app = make();
    const srv = await app.listen({ port: 0, tls: { ...server, requestCert: true, clientCa: trustedCa } });
    try {
      await assert.rejects(request(portOf(srv)));
    } finally {
      await app.close();
    }
  });

  it('rejectUnauthorized: false: outra CA chega com authorized false e authorizationError; ausente vira undefined', async () => {
    const app = make();
    const srv = await app.listen({ port: 0, tls: { ...server, requestCert: true, rejectUnauthorized: false, clientCa: trustedCa } });
    try {
      const bad = await request(portOf(srv), intruder);
      assert.equal(bad.status, 200);
      assert.equal(bad.cert?.authorized, false);
      assert.match(String(bad.cert?.authorizationError), /UNABLE_TO_VERIFY|SELF_SIGNED|CERT/);
      assert.equal(bad.cert?.subject.CN, 'intruder');
      const none = await request(portOf(srv));
      assert.equal(none.status, 200);
      assert.equal(none.cert, null);
    } finally {
      await app.close();
    }
  });

  it('requestCert sem clientCa falha no listen()', async () => {
    const app = make();
    await assert.rejects(app.listen({ port: 0, tls: { ...server, requestCert: true } }), /tls\.requestCert needs tls\.clientCa/);
  });

  it('SNI herda a clientCa; a `ca` do certificado do servidor é somada, não substituída', async () => {
    const app = make();
    const srv = await app.listen({
      port: 0,
      tls: { sni: { localhost: { ...server, ca: [] } }, requestCert: true, clientCa: [trustedCa] },
    });
    try {
      assert.equal((await request(portOf(srv), client)).cert?.authorized, true);
      await assert.rejects(request(portOf(srv), intruder));
    } finally {
      await app.close();
    }
  });

  it('sem requestCert, ctx.clientCertificate é undefined mesmo em HTTPS', async () => {
    const app = make();
    const srv = await app.listen({ port: 0, tls: server });
    try {
      assert.equal((await request(portOf(srv), client)).cert, null);
    } finally {
      await app.close();
    }
  });

  it('reloadTLS troca a clientCa: quem era aceito passa a ser recusado e vice-versa', async () => {
    const app = make();
    const srv = await app.listen({ port: 0, tls: { ...server, requestCert: true, clientCa: trustedCa } });
    const port = portOf(srv);
    try {
      assert.equal((await request(port, client)).cert?.authorized, true);
      app.reloadTLS({ ...server, requestCert: true, clientCa: otherCa });
      await assert.rejects(request(port, client2));
      assert.equal((await request(port, intruder)).cert?.subject.CN, 'intruder');
    } finally {
      await app.close();
    }
  });

  it('o certificado é calculado só na primeira leitura e memoizado', () => {
    let calls = 0;
    const socket = {
      encrypted: true,
      authorized: true,
      getPeerCertificate: () => {
        calls++;
        return {};
      },
    };
    const ctx = new Context({ url: '/', headers: {}, socket } as never, {} as never);
    assert.equal(calls, 0);
    assert.equal(ctx.clientCertificate, undefined);
    assert.equal(ctx.clientCertificate, undefined);
    assert.equal(calls, 1);
  });
});

describe('mTLS atrás de proxy (F-36)', () => {
  const encoded = encodeURIComponent(clientPem);

  it('com trustProxy e clientCertHeader: source proxy, parse do PEM URL-encoded', async () => {
    const app = createApp({ logger: false, shutdown: false, trustProxy: true, clientCertHeader: 'X-Client-Cert' }).mount(Who);
    const res = await app.inject({ url: '/', headers: { 'x-client-cert': encoded } });
    assert.equal(res.status, 200);
    const cert = (res.json() as Reply).cert;
    assert.ok(cert);
    assert.equal(cert.source, 'proxy');
    assert.equal(cert.authorized, true);
    assert.deepEqual(cert.subject, { CN: 'svc-billing', O: 'Acme' });
    assert.match(cert.fingerprint256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  it('sem trustProxy o header é ignorado', async () => {
    const app = createApp({ logger: false, shutdown: false, clientCertHeader: 'x-client-cert' }).mount(Who);
    const res = await app.inject({ url: '/', headers: { 'x-client-cert': encoded } });
    assert.equal((res.json() as Reply).cert, null);
  });

  it('sem clientCertHeader o header é ignorado, mesmo com trustProxy', async () => {
    const app = createApp({ logger: false, shutdown: false, trustProxy: true }).mount(Who);
    const res = await app.inject({ url: '/', headers: { 'x-client-cert': encoded } });
    assert.equal((res.json() as Reply).cert, null);
  });

  it('header ausente: undefined', async () => {
    const app = createApp({ logger: false, shutdown: false, trustProxy: true, clientCertHeader: 'x-client-cert' }).mount(Who);
    assert.equal(((await app.inject('/')).json() as Reply).cert, null);
  });

  it('header malformado vira undefined com aviso no log, nunca 500', async () => {
    const warns: unknown[] = [];
    const logger: Logger = {
      debug() {},
      info() {},
      error() {},
      warn: (...a: unknown[]) => void warns.push(a),
      child: () => logger,
    };
    const app = createApp({ logger, shutdown: false, trustProxy: true, clientCertHeader: 'x-client-cert' }).mount(Who);
    for (const bad of ['lixo', '%E0%A4%A', encodeURIComponent('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----')]) {
      const res = await app.inject({ url: '/', headers: { 'x-client-cert': bad } });
      assert.equal(res.status, 200);
      assert.equal((res.json() as Reply).cert, null);
    }
    assert.equal(warns.length, 3);
  });

  it('HTTP comum sem proxy: undefined', async () => {
    const app = make();
    assert.equal(((await app.inject('/')).json() as Reply).cert, null);
  });
});
