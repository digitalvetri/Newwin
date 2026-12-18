import { hmacBase64Url, safeEqual } from '../auth/crypto';

/**
 * Short-lived file links (§27.11, §29.2 "Files"). A token is `<payload>.<mac>`: the payload is
 * base64url JSON, the MAC is HMAC-SHA-256 under the session key with the link's purpose mixed in,
 * so an upload token cannot be used as a view token. Tokens are bound to one user and expire.
 * Any fault (bad shape, bad MAC, expired, other user) reads the same to the caller: link_expired.
 */
export type LinkPurpose = 'upload' | 'view';

export interface LinkClaims {
  /** File ID. */
  f: string;
  /** User the link was issued to. */
  u: string;
  /** Expiry, seconds since the epoch. */
  e: number;
  [k: string]: unknown;
}

export function signLink(key: Buffer, purpose: LinkPurpose, claims: LinkClaims): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `${payload}.${hmacBase64Url(key, `${purpose}:${payload}`)}`;
}

/** Returns the claims, or null when the token is not valid for this user right now. */
export function verifyLink(key: Buffer, purpose: LinkPurpose, token: string, userId: string, now = Date.now()): LinkClaims | null {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const payload = token.slice(0, dot);
  if (!safeEqual(token.slice(dot + 1), hmacBase64Url(key, `${purpose}:${payload}`))) return null;
  let claims: LinkClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as LinkClaims;
  } catch {
    return null;
  }
  if (typeof claims.f !== 'string' || typeof claims.u !== 'string' || typeof claims.e !== 'number') return null;
  if (claims.u !== userId) return null;
  if (claims.e * 1000 <= now) return null;
  return claims;
}
