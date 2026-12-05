import { type Context, createApp, Post, Router } from 'flowingts';

const PERIGOSAS = new Set(['__proto__', 'constructor', 'prototype']);

/** Lê `application/x-www-form-urlencoded`: chaves repetidas viram array (`a=1&a=2` → `{ a: ['1', '2'] }`). */
export function urlencoded(raw: Buffer): Record<string, string | string[]> {
  const out = Object.create(null) as Record<string, string | string[]>;
  for (const [chave, valor] of new URLSearchParams(raw.toString('utf8'))) {
    if (PERIGOSAS.has(chave)) continue;
    const atual = out[chave];
    out[chave] = atual === undefined ? valor : Array.isArray(atual) ? [...atual, valor] : [atual, valor];
  }
  return out;
}

@Router('/contato')
export class ContatoRoutes {
  @Post('/')
  enviar(ctx: Context) {
    return { recebido: ctx.body };
  }
}

export function buildApp(options: { bodyLimit?: number } = {}) {
  return createApp({
    ...options,
    parsers: { 'application/x-www-form-urlencoded': urlencoded },
  }).mount(ContatoRoutes);
}
