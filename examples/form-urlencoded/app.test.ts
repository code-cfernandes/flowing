import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildApp } from './app.ts';

describe('exemplo form-urlencoded', () => {
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const enviar = (app: ReturnType<typeof buildApp>, body: string) => app.inject({ method: 'POST', url: '/contato', headers, body });

  it('lê campos simples', async () => {
    const r = await enviar(buildApp(), 'nome=Ana+Maria&email=ana%40igreja.org');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json(), { recebido: { nome: 'Ana Maria', email: 'ana@igreja.org' } });
  });

  it('chaves repetidas viram array', async () => {
    const r = await enviar(buildApp(), 'a=1&a=2&a=3&b=x');
    assert.deepEqual(r.json(), { recebido: { a: ['1', '2', '3'], b: 'x' } });
  });

  it('__proto__, constructor e prototype não poluem nem aparecem no objeto', async () => {
    const r = await enviar(buildApp(), '__proto__=1&constructor=2&prototype=3&ok=4');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json(), { recebido: { ok: '4' } });
    assert.equal(({} as Record<string, unknown>).ok, undefined);
    assert.equal(Object.hasOwn(Object.prototype, '1'), false);
  });

  it('corpo acima do bodyLimit responde 413', async () => {
    const r = await enviar(buildApp({ bodyLimit: 16 }), `texto=${'x'.repeat(100)}`);
    assert.equal(r.status, 413);
  });
});
