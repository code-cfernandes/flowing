# Formulário urlencoded

Um parser de `application/x-www-form-urlencoded` para `createApp({ parsers })`, enquanto o FlowingTS não traz um nativo.

- **Chaves repetidas:** `a=1&a=2` vira `{ a: ['1', '2'] }`, como na query (o `Object.fromEntries` perderia o primeiro valor).
- **Prototype pollution:** o objeto não herda de `Object.prototype` e `__proto__`, `constructor` e `prototype` são descartados.
- **Tamanho:** o corpo acima do `bodyLimit` recebe 413, antes de chegar ao parser.
- **CSRF:** formulário é um tipo que o navegador envia de outro site sem preflight. Com sessão por cookie, use o `csrf()`.

```bash
pnpm exec tsx examples/form-urlencoded/server.ts
curl -d 'a=1&a=2' http://localhost:3000/contato
```

Testes: `node --import tsx --test examples/form-urlencoded/app.test.ts`, ou `pnpm test:examples` para todos.
