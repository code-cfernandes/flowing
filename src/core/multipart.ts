import { kMultipart } from './symbols.ts';

/**
 * O valor de `multipart()`, registrado em `parsers`. É opaco de propósito, e não uma função: a leitura do formulário
 * acontece na rota, e um parser comum em volta dele leria o corpo cedo demais e quebraria o upload.
 */
export interface MultipartParser {
  readonly [kMultipart]: true;
}

const MULTIPART: MultipartParser = Object.freeze({ [kMultipart]: true as const });

/**
 * Formulários `multipart/form-data` **só de texto** (F-57), desligado até ser registrado:
 * `createApp({ parsers: { 'multipart/form-data': multipart() } })`.
 *
 * - Rotas sem `files` recebem os campos em `ctx.body`, validados pelo contrato com coerção, como no upload.
 * - Rotas com `files` não mudam. Uma parte de arquivo numa rota sem `files` recebe 400 `UNEXPECTED_FILE`.
 * - O corpo é lido na rota, depois dos middlewares e guards: nos middlewares, `ctx.body` é `undefined`. Um middleware
 *   que consome o corpo (como o `multer`) continua funcionando; ler `ctx.req` dentro do handler, não.
 * - Limites: o `bodyLimit` para o corpo inteiro e os `uploads.limits` para campos e partes.
 *
 * Atenção: o navegador envia este tipo de outro site sem preflight, e o registro vale para o app inteiro. Com sessão por
 * cookie, use o `csrf()`.
 */
export function multipart(): MultipartParser {
  return MULTIPART;
}
