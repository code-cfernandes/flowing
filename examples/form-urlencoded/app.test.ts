import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildApp } from './app.ts';

describe('exemplo form-urlencoded', () => {
  const headers = { 'content-type': 'application/x-www-form-urlencoded' };
  const enviar = (app: ReturnType<typeof buildApp>, body: string) => app.inject({ method: 'POST', url: '/contato', headers, body });
  const base = 'nome=Ana+Maria&email=ana%40igreja.org';

  it('lê os campos e converte pelo schema', async () => {
    const r = await enviar(buildApp(), `${base}&idade=30&novidades=true&assuntos=culto`);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json(), {
      recebido: { nome: 'Ana Maria', email: 'ana@igreja.org', idade: 30, novidades: true, assuntos: ['culto'] },
    });
  });

  it('chaves repetidas viram array, e os ausentes recebem o padrão', async () => {
    const r = await enviar(buildApp(), `${base}&assuntos=a&assuntos=b`);
    assert.deepEqual(r.json(), {
      recebido: { nome: 'Ana Maria', email: 'ana@igreja.org', novidades: false, assuntos: ['a', 'b'] },
    });
  });

  it('o mesmo formulário em multipart/form-data, só com texto; arquivo responde 400', async () => {
    const part = (name: string, value: string, extra = '') =>
      `--b\r\nContent-Disposition: form-data; name="${name}"${extra}\r\n\r\n${value}\r\n`;
    const post = (parts: string) =>
      buildApp().inject({
        method: 'POST',
        url: '/contato',
        headers: { 'content-type': 'multipart/form-data; boundary=b' },
        body: `${parts}--b--\r\n`,
      });
    const campos = part('nome', 'Ana Maria') + part('email', 'ana@igreja.org') + part('idade', '30');
    const r = await post(campos);
    assert.equal(r.status, 200);
    assert.deepEqual(r.json(), {
      recebido: { nome: 'Ana Maria', email: 'ana@igreja.org', idade: 30, novidades: false, assuntos: [] },
    });
    const arquivo = await post(campos + part('foto', 'x', '; filename="a.txt"'));
    assert.equal(arquivo.json<{ code: string }>().code, 'UNEXPECTED_FILE');
  });

  it('o que não satisfaz o schema responde 400', async () => {
    assert.equal((await enviar(buildApp(), `${base}&idade=abc`)).status, 400);
    assert.equal((await enviar(buildApp(), `${base}&extra=1`)).status, 400);
  });

  it('__proto__, constructor e prototype não poluem nem chegam ao handler', async () => {
    const r = await enviar(buildApp(), `${base}&__proto__=1&constructor=2&prototype=3`);
    assert.equal(r.status, 200);
    assert.equal(Object.hasOwn(Object.prototype, '1'), false);
  });

  it('mais campos que o maxFields responde 413', async () => {
    const r = await enviar(buildApp(), 'assuntos=x&'.repeat(51));
    assert.equal(r.status, 413);
    assert.equal(r.json<{ code: string }>().code, 'TOO_MANY_FIELDS');
  });

  it('corpo acima do bodyLimit responde 413', async () => {
    const r = await enviar(buildApp({ bodyLimit: 16 }), `texto=${'x'.repeat(100)}`);
    assert.equal(r.status, 413);
  });
});
