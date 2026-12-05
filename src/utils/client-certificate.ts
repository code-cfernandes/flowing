import { X509Certificate } from 'node:crypto';
import type { PeerCertificate } from 'node:tls';

/**
 * Certificado apresentado pelo cliente (mTLS, F-36). `source` diz de onde veio: `'tls'` (a conexão com o
 * próprio app) ou `'proxy'` (header repassado por um proxy confiável).
 */
export interface ClientCertificate {
  /** Ex.: `{ CN: 'svc-billing', O: 'Acme' }`. */
  subject: Readonly<Record<string, string>>;
  issuer: Readonly<Record<string, string>>;
  /** SHA-256 em hex maiúsculo com `:` (o formato do Node), ex.: `AB:CD:...`. */
  fingerprint256: string;
  serialNumber: string;
  validFrom: Date;
  validTo: Date;
  /** `socket.authorized` na conexão TLS; no caminho de proxy, `true` (o proxy é a autoridade). */
  authorized: boolean;
  /** Ex.: `'UNABLE_TO_VERIFY_LEAF_SIGNATURE'`. */
  authorizationError?: string;
  source: 'tls' | 'proxy';
}

type DnLike = Record<string, string | string[] | undefined>;

function normalizeDn(dn: DnLike | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [k, v] of Object.entries(dn ?? {})) {
    if (v !== undefined) out[k] = Array.isArray(v) ? v.join(', ') : v;
  }
  return out;
}

/** Do certificado de uma conexão TLS (`socket.getPeerCertificate()`); objeto vazio (sem certificado) → `undefined`. */
export function fromPeerCertificate(
  peer: PeerCertificate,
  authorized: boolean,
  authorizationError: string | Error | null | undefined,
): ClientCertificate | undefined {
  if (!peer?.fingerprint256) return undefined;
  const cert: ClientCertificate = {
    subject: normalizeDn(peer.subject as unknown as DnLike),
    issuer: normalizeDn(peer.issuer as unknown as DnLike),
    fingerprint256: peer.fingerprint256,
    serialNumber: peer.serialNumber,
    validFrom: new Date(peer.valid_from),
    validTo: new Date(peer.valid_to),
    authorized,
    source: 'tls',
  };
  if (!authorized && authorizationError) cert.authorizationError = String(authorizationError);
  return cert;
}

/** Converte o DN multilinha do `X509Certificate` (`CN=a\nO=b`) em objeto. */
function parseDn(dn: string): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const line of dn.split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) {
      const key = line.slice(0, eq);
      const value = line.slice(eq + 1);
      out[key] = key in out ? `${out[key]}, ${value}` : value;
    }
  }
  return out;
}

/**
 * Do header de um proxy: PEM URL-encoded (nginx `$ssl_client_escaped_cert`). Devolve `undefined` se o valor
 * for malformado; nunca lança.
 */
export function fromProxyHeader(value: string | string[] | undefined): ClientCertificate | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return undefined;
  try {
    const x = new X509Certificate(decodeURIComponent(raw));
    return {
      subject: parseDn(x.subject),
      issuer: parseDn(x.issuer),
      fingerprint256: x.fingerprint256,
      serialNumber: x.serialNumber,
      validFrom: new Date(x.validFrom),
      validTo: new Date(x.validTo),
      authorized: true,
      source: 'proxy',
    };
  } catch {
    return undefined;
  }
}
