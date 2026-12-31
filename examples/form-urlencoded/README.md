# Formulário urlencoded

Um `<form>` comum recebido com o parser nativo, `urlencoded()`, e validado por um schema tipado.

- **Coerção:** tudo chega como texto, e o schema converte (`idade=30` vira número, `novidades=true` vira booleano, um único `assuntos=a` vira array). Um checkbox sem `value` envia `on`, que não é booleano: use `value="true"`.
- **Chaves repetidas:** `assuntos=a&assuntos=b` vira `['a', 'b']`.
- **Prototype pollution:** o objeto não tem protótipo, e `__proto__`, `constructor` e `prototype` são descartados.
- **Limites:** o corpo acima do `bodyLimit` e os campos acima do `maxFields` recebem 413.
- **CSRF:** formulário é um tipo que o navegador envia de outro site sem preflight. Com sessão por cookie, use o `csrf()`.

```bash
pnpm exec tsx examples/form-urlencoded/server.ts
curl -d 'nome=Ana&email=ana@x.org&assuntos=a&assuntos=b' http://localhost:3000/contato
```

Testes: `node --import tsx --test examples/form-urlencoded/app.test.ts`, ou `pnpm test:examples` para todos.
