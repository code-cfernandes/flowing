import { type Context, createApp, multipart, Post, Router, type RouteSchemas, Type, urlencoded } from 'flowingts';

const contato = {
  body: Type.Object(
    {
      nome: Type.String({ minLength: 2 }),
      email: Type.String({ minLength: 3 }),
      // Tudo chega como texto: o formulário é validado com coerção, como a query.
      idade: Type.Optional(Type.Integer({ minimum: 0 })),
      novidades: Type.Boolean({ default: false }),
      assuntos: Type.Array(Type.String(), { default: [] }),
    },
    { additionalProperties: false },
  ),
} satisfies RouteSchemas;

@Router('/contato')
export class ContatoRoutes {
  @Post('/', contato)
  enviar(ctx: Context<typeof contato>) {
    return { recebido: ctx.body };
  }
}

export function buildApp(options: { bodyLimit?: number } = {}) {
  return createApp({
    ...options,
    // Os parsers valem para o app inteiro. Com sessão por cookie, use também o `csrf()`.
    parsers: {
      'application/x-www-form-urlencoded': urlencoded({ maxFields: 50 }),
      // O mesmo formulário enviado com `new FormData(form)`: só campos de texto.
      'multipart/form-data': multipart(),
    },
  }).mount(ContatoRoutes);
}
