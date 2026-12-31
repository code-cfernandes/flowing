---

description: "Ler body JSON, query string e formulários, com limites e proteção contra prototype pollution, e trocar os parsers."

---

# Formatos de entrada

O FlowingTS lê body JSON por padrão (com `bodyLimit` e proteção contra prototype pollution) e a query string em formato plano. Os dois podem ser estendidos.

## Outros formatos de body

`parsers` registra um parser por tipo de mídia, além do JSON:

```ts
import { createApp, urlencoded } from 'flowingts';
import YAML from 'yaml';

createApp({
  parsers: {
    'application/yaml': (raw) => YAML.parse(raw.toString('utf8')),
    'application/x-www-form-urlencoded': urlencoded(), // nativo, veja abaixo
  },
});
```

- O parser recebe o corpo cru (um `Buffer`), já limitado pelo `bodyLimit` (acima dele, 413), e pode ser assíncrono.
- O resultado passa pela mesma proteção contra prototype pollution do JSON (`protoPoisoning`) e é validado pelo contrato da rota, como qualquer body.
- Se o parser lançar, a resposta é 400 `INVALID_BODY`, sem expor a mensagem original.
- Um tipo sem parser não é lido: o corpo continua disponível em `ctx.req`, como para o `multer` (veja [Vindo do Express](./vindo-do-express#middlewares-do-express-upload-com-multer)).
- O JSON é nativo e não pode ser substituído; a chave precisa ser um tipo de mídia. Os dois erros aparecem na criação do app.

## Formulários urlencoded {#formularios-urlencoded}

Para um `<form>` comum, o FlowingTS traz o `urlencoded()`, desligado até ser registrado em `parsers`:

```ts
import { type Context, createApp, Post, Router, type RouteSchemas, Type, urlencoded } from 'flowingts';

const contato = {
  body: Type.Object({
    nome: Type.String(),
    idade: Type.Integer(),
    assuntos: Type.Array(Type.String(), { default: [] }),
  }),
} satisfies RouteSchemas;

@Router('/contato')
class ContatoRoutes {
  @Post('/', contato) enviar(ctx: Context<typeof contato>) {
    return ctx.body; // idade é número, assuntos é array
  }
}

createApp({
  parsers: { 'application/x-www-form-urlencoded': urlencoded({ maxFields: 100 }) },
}).mount(ContatoRoutes);
```

Há um exemplo executável em `examples/form-urlencoded/`.

| Entrada                                 | `ctx.body`                                       |
| --------------------------------------- | ------------------------------------------------ |
| `nome=Ana+Maria&email=ana%40x.org`      | `{ nome: 'Ana Maria', email: 'ana@x.org' }`      |
| `a=1&a=2&b=x`                           | `{ a: ['1', '2'], b: 'x' }`                      |
| `a=&b`                                  | `{ a: '', b: '' }`                               |
| `a[b]=1`                                | `{ 'a[b]': '1' }` (sem sintaxe aninhada)         |
| `__proto__`, `constructor`, `prototype` | descartadas, mesmo com `protoPoisoning: 'error'` |
| corpo vazio                             | `{}`                                             |

- O objeto não tem protótipo. `%` malformado e UTF-8 inválido não geram erro, como na query.
- **`maxFields`** (padrão 1000) é conferido antes de decodificar: acima dele, 413 `TOO_MANY_FIELDS`. O `bodyLimit` continua valendo (413 `PAYLOAD_TOO_LARGE`).
- **`charset`:** ausente, `utf-8` ou `us-ascii`. Outro recebe 415 `UNSUPPORTED_CHARSET`.
- **OpenAPI:** o documento continua mostrando o body como `application/json`, como para qualquer tipo em `parsers`.

### Validação com coerção

Tudo num formulário é texto. Com TypeBox, o body deste parser é validado com a mesma coerção da query e do [upload](./uploads): `n=30` satisfaz `Type.Integer()`, `ok=true` satisfaz `Type.Boolean()` e `tags=a` satisfaz `Type.Array(Type.String())`. O body JSON continua estrito. Atenção:

- um checkbox sem `value` envia `on`, que não é booleano: use `value="true"`;
- um campo numérico vazio (`n=`) é recusado;
- uma chave repetida num campo `Type.String()` é recusada.

Com Zod, Valibot ou ArkType não há coerção automática, como em `params` e `query`: use `z.coerce.number()` e, para chaves que podem repetir, uma união de `string` e array.

::: warning Formulários e CSRF
O navegador envia `application/x-www-form-urlencoded`, `multipart/form-data` e `text/plain` de outro site sem preflight. Registrar um parser vale para o **app inteiro**: uma rota com sessão por cookie que só esperava JSON passa a aceitar um `<form>` externo. Use o `csrf()` (veja [Segurança](./seguranca#formularios-e-csrf)).
:::

## Query aninhada

O parser padrão entende queries planas (`?tag=a&tag=b` vira `{ tag: ['a', 'b'] }`). Para sintaxes aninhadas, como `?filter[status]=ativo&sort[]=nome`, troque o parser, por exemplo pelo `qs`, instalado no seu projeto:

```ts
import qs from 'qs';

createApp({
  queryParser: (raw) => qs.parse(raw, { depth: 3, arrayLimit: 50, parameterLimit: 1000 }),
});
```

- O retorno passa por um filtro recursivo que remove `__proto__`, `constructor` e `prototype` em qualquer nível, mesmo que o parser os deixe passar.
- Se o parser lançar (ou não devolver um objeto), a resposta é 400 `INVALID_QUERY`, sem expor a mensagem.
- O `queryMaxKeys` vale só para o parser padrão: com um parser próprio, os limites são dele (`parameterLimit`, `depth`, `arrayLimit` no `qs`).
- O contrato `query` da rota valida o objeto aninhado normalmente.
