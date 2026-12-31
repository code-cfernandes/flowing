import { type BodyParser, NativeParserError } from './body-parser.ts';
import type { Context } from './context.ts';
import { kFiles, kParsesEmpty } from './symbols.ts';
import type { UploadedFile } from './uploads/types.ts';

export interface UrlencodedOptions {
  /** Máximo de campos (pares chave/valor) por corpo. Acima dele, 413 `TOO_MANY_FIELDS`. Padrão: 1000. */
  maxFields?: number;
}

const DEFAULT_MAX_FIELDS = 1000;
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const CHARSETS = new Set(['utf-8', 'us-ascii']);
const AMPERSAND = 38;
/** Segmento sem `=`: um nome só, que o `URLSearchParams` lê como valor vazio. */
const BARE_KEY = /(?<![^&])[^&=]+(?![^&])/g;
/** Um formulário urlencoded não traz arquivos: o mapa vazio é o mesmo para todas as requisições. */
const NO_FILES: ReadonlyMap<string, readonly UploadedFile[]> = new Map();

/**
 * Parser nativo de `application/x-www-form-urlencoded` (F-52), desligado até ser registrado:
 * `createApp({ parsers: { 'application/x-www-form-urlencoded': urlencoded() } })`.
 *
 * - Chaves repetidas viram array (`a=1&a=2` → `{ a: ['1', '2'] }`); não há sintaxe aninhada.
 * - O objeto não tem protótipo, e `__proto__`, `constructor` e `prototype` são descartadas.
 * - Corpo vazio vira `{}`; um `charset` diferente de `utf-8` e `us-ascii` recebe 415 `UNSUPPORTED_CHARSET`.
 * - Com TypeBox, o body é validado com coerção, como a query. Com Standard Schema, use `z.coerce`.
 *
 * Atenção: o navegador envia este tipo de outro site sem preflight, e o parser vale para o app inteiro. Com sessão por
 * cookie, use o `csrf()`.
 */
export function urlencoded(options: UrlencodedOptions = {}): BodyParser {
  const maxFields = options.maxFields ?? DEFAULT_MAX_FIELDS;
  if (!Number.isInteger(maxFields) || maxFields < 1) {
    throw new Error(`[flowing] urlencoded(): maxFields must be a positive integer, got ${maxFields}.`);
  }

  const parse = (raw: Buffer, ctx: Context): Record<string, string | string[]> => {
    assertCharset(ctx.req.headers['content-type']);
    // Antes de decodificar: é o que torna o limite efetivo contra corpos com muitos campos.
    assertFieldCount(raw, maxFields);
    const out = Object.create(null) as Record<string, string | string[]>;
    // O `=` acrescentado não muda o resultado: o `URLSearchParams` do Node tem custo quadrático em `a&a&a…`.
    // O `&` à frente impede que ele descarte um `?` inicial, que num corpo faz parte do nome do campo.
    const text = raw.toString('utf8').replace(BARE_KEY, '$&=');
    for (const [key, value] of new URLSearchParams(`&${text}`)) {
      if (UNSAFE_KEYS.has(key)) continue;
      const prev = out[key];
      if (prev === undefined) out[key] = value;
      else if (Array.isArray(prev)) prev.push(value);
      else out[key] = [prev, value];
    }
    // Marca o body como vindo de um formulário: a validação usa coerção, como no upload (F-46).
    ctx[kFiles] ??= NO_FILES;
    return out;
  };
  return Object.assign(parse, { [kParsesEmpty]: true });
}

function assertCharset(contentType: string | undefined): void {
  for (const param of (contentType ?? '').split(';').slice(1)) {
    const [name = '', value = ''] = param.split('=');
    if (name.trim().toLowerCase() !== 'charset') continue;
    if (
      !CHARSETS.has(
        value
          .trim()
          .replace(/^"(.*)"$/, '$1')
          .toLowerCase(),
      )
    ) {
      throw new NativeParserError(415, 'Unsupported charset', 'UNSUPPORTED_CHARSET');
    }
  }
}

/** Conta os segmentos não vazios entre `&`, parando no primeiro acima do limite. */
function assertFieldCount(raw: Buffer, maxFields: number): void {
  let count = 0;
  let previous = AMPERSAND;
  for (const byte of raw) {
    if (previous === AMPERSAND && byte !== AMPERSAND && ++count > maxFields) {
      throw new NativeParserError(413, 'Too many fields', 'TOO_MANY_FIELDS');
    }
    previous = byte;
  }
}
