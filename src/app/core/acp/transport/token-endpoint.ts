/**
 * The browser-sign-in token mint: one URL whose answer carries a bearer
 * token, fetched with the browser's own credentials (`credentials:
 * 'include'`), so whatever signs the browser in — Kerberos via the OS, a
 * client certificate, an existing session — happens in the HTTP layer and
 * is invisible here. The ask is a POST — the OAuth token endpoint's method
 * (RFC 6749 §3.2), the one standard minters answer, so a 405 back is stated
 * as the method mismatch it is, not as a sign-in failure. What is visible
 * is the answer: a token at a JSON path, and its lifetime. The connection
 * can add request headers of its own — a Content-Type for a minter that
 * parses one, a header of the deployment's own; one that is not
 * CORS-safelisted makes the mint preflight, so the endpoint must allow it.
 *
 * Sign-in has to work without interaction: a redirect to a login page inside
 * a `fetch` cannot be answered — the browser fills in no form — so an
 * endpoint that wants interaction answers as a refusal, and the connect
 * states that rather than prompting. The minted token is a secret, and it
 * lives in this tab's memory only, never in either persisted document: the
 * endpoint re-mints silently, so losing it — a reload, a new tab — costs
 * one request.
 *
 * One token per endpoint URL for the whole tab: connections that share an
 * endpoint share the entry, a mint already in flight is joined rather than
 * repeated, and the entry is held for the lifetime the answer stated minus a
 * safety margin (a tenth of it, clamped to 5 s … 5 min), so a 12-hour token
 * survives a night of reconnects while a 30-second one is never held stale.
 * The lifetime comes from the answer (`expires_in`, or a configured JSON
 * path), else from the token's own JWT `exp`, else the configured fallback.
 * `forgetMintedToken` drops the entry — the ticket exchange's remedy for a
 * token the server rejected (`ticket-transport.ts`).
 */
import { readJsonPath } from './json-path';

/** One request header the mint sends: a name and its value. */
export interface TokenHeader {
  name: string;
  value: string;
}

/** Where a browser-sign-in token comes from, and how to read its answer. */
export interface TokenEndpointConfig {
  /** The URL the browser signs in to; its answer carries the token. */
  tokenUrl: string;
  /** The JSON path of the minted token in the answer; '' is OAuth's `access_token`. */
  tokenPath: string;
  /** The JSON path of the token's lifetime in seconds; '' is OAuth's `expires_in`. */
  expiresInPath: string;
  /** Request headers sent with the mint, on top of the default `accept`. */
  tokenHeaders: TokenHeader[];
  /** Minutes to hold a token that states no lifetime anywhere; 0 holds it for `DEFAULT_FALLBACK_MINUTES`. */
  fallbackMinutes: number;
}

/** Each failure of the mint, with the one meaning the UI can state for it. */
export type TokenMintFailure = 'unreachable' | 'refused' | 'malformed';

/** A failure of the mint, carrying its meaning. */
export class TokenMintError extends Error {
  constructor(
    readonly failure: TokenMintFailure,
    message: string,
  ) {
    super(message);
    this.name = 'TokenMintError';
  }
}

/** A token, and the moment after which the next ask must mint a fresh one. */
interface MintedToken {
  value: string;
  refreshAfter: number;
}

const DEFAULT_TOKEN_PATH = 'access_token';
const DEFAULT_EXPIRES_PATH = 'expires_in';
const DEFAULT_FALLBACK_MINUTES = 60;

/** The tab's tokens: endpoint URL → the mint in flight, or the minted token. */
const minted = new Map<string, Promise<MintedToken> | MintedToken>();

/**
 * The bearer token for an endpoint: the cached one while it holds, the mint
 * in flight when one is, and otherwise a fresh `fetch`. Every caller of a
 * concurrent mint is handed the same request's answer.
 */
export async function mintedToken(config: TokenEndpointConfig): Promise<string> {
  const entry = minted.get(config.tokenUrl);
  if (entry instanceof Promise) return (await entry).value;
  if (entry && Date.now() < entry.refreshAfter) return entry.value;
  const flight = mint(config).then(
    (token) => {
      minted.set(config.tokenUrl, token);
      return token;
    },
    (err: unknown) => {
      minted.delete(config.tokenUrl);
      throw err;
    },
  );
  minted.set(config.tokenUrl, flight);
  return (await flight).value;
}

/** Drop the entry for an endpoint; the next `mintedToken` fetches again. */
export function forgetMintedToken(tokenUrl: string): void {
  minted.delete(tokenUrl);
}

/** A token endpoint has to be an `http(s)` URL; the dialog refuses the rest. */
export function isValidTokenUrl(url: string): boolean {
  try {
    const protocol = new URL(url).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The headers a connection configured for its mint, read from the dialog's
 * `Name: value` lines: the pairs that parse, and the first line that does
 * not (null when all do) — the dialog states it, the mint sends the rest.
 */
export function parseTokenHeaders(text: string): { headers: TokenHeader[]; error: string | null } {
  const headers: TokenHeader[] = [];
  let error: string | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const match = HEADER_LINE.exec(line);
    const value = match ? match[2].trim() : '';
    if (!match || CONTROL_CHAR.test(value)) {
      error ??= `One Name: value pair per line; this is not one: ${line}`;
      continue;
    }
    headers.push({ name: match[1], value });
  }
  return { headers, error };
}

/** A header name is an HTTP token; a value is anything without control characters. */
const HEADER_LINE = /^([!#$%&'*+\-.^_`|~0-9A-Za-z]+)[ \t]*:[ \t]*(.*)$/;
const CONTROL_CHAR = /[\x00-\x1f\x7f]/;

/** One mint: sign in through the browser, then read the token and its lifetime. */
async function mint(config: TokenEndpointConfig): Promise<MintedToken> {
  // `set`, so a configured header replaces the default it names instead of
  // riding beside it: the mint's own accept yields to one of the connection's.
  const headers = new Headers({ accept: 'application/json' });
  for (const header of config.tokenHeaders) headers.set(header.name, header.value);
  let response: Response;
  try {
    response = await fetch(config.tokenUrl, {
      method: 'POST',
      credentials: 'include',
      headers,
    });
  } catch {
    // `fetch` throws when the request could not be made at all: the
    // endpoint is unreachable, its certificate is not trusted in this
    // browser, or it refused this page (CORS) — a browser reports no reason,
    // so none of the causes is detected.
    throw new TokenMintError(
      'unreachable',
      `Could not reach the token endpoint at ${config.tokenUrl}: it is unreachable, its certificate is not trusted in this browser yet, or it refused the request (CORS).`,
    );
  }
  if (!response.ok) {
    if (response.status === 405) {
      throw new TokenMintError(
        'refused',
        `The token endpoint at ${config.tokenUrl} answered 405: it does not accept POST, the method the OAuth token endpoint requires.`,
      );
    }
    throw new TokenMintError(
      'refused',
      `The token endpoint at ${config.tokenUrl} answered ${response.status}: the browser is not signed in to it, or it does not admit this page. Sign-in here has to work without interaction.`,
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const tokenPath = config.tokenPath || DEFAULT_TOKEN_PATH;
  const token = readJsonPath(body, tokenPath);
  if (typeof token !== 'string' || !token) {
    throw new TokenMintError(
      'malformed',
      `The token endpoint at ${config.tokenUrl} answered no token: expected JSON with a string at '${tokenPath}' — check the URL and the advanced paths.`,
    );
  }
  const lifetime = tokenLifetimeMs(token, body, config);
  return { value: token, refreshAfter: Date.now() + lifetime - marginMs(lifetime) };
}

/**
 * How long a token is held for: the seconds the answer states, else the
 * token's own JWT expiry, else the configured fallback.
 */
function tokenLifetimeMs(token: string, body: unknown, config: TokenEndpointConfig): number {
  const stated = readJsonPath(body, config.expiresInPath || DEFAULT_EXPIRES_PATH);
  if (typeof stated === 'number' && Number.isFinite(stated) && stated > 0) return stated * 1000;
  const expiry = jwtExpiryMs(token);
  if (expiry !== null && expiry > Date.now()) return expiry - Date.now();
  const fallback = config.fallbackMinutes > 0 ? config.fallbackMinutes : DEFAULT_FALLBACK_MINUTES;
  return fallback * 60_000;
}

/**
 * Held back from a lifetime before the cached token is asked for again: a
 * tenth of it, clamped so a short-lived token is never held stale and a
 * long-lived one is not re-minted on every socket.
 */
function marginMs(lifetime: number): number {
  return Math.min(5 * 60_000, Math.max(5_000, lifetime / 10));
}

/** The `exp` claim of a JWT-shaped token as epoch ms; null when there is none to read. */
function jwtExpiryMs(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const claims = JSON.parse(new TextDecoder().decode(base64UrlBytes(parts[1]))) as {
      exp?: unknown;
    };
    return typeof claims.exp === 'number' && Number.isFinite(claims.exp) ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Base64url as UTF-8 bytes; `atob` answers the base64 half once the URL-safe alphabet is swapped. */
function base64UrlBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const bytes = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(bytes, (ch) => ch.charCodeAt(0));
}
