/**
 * The ticketed `Transport`: a credential exchanged for a single-use ticket
 * at the server's ticket endpoint, the ticket presented as a WebSocket
 * subprotocol. A browser cannot put an `Authorization` header on a
 * WebSocket, but `fetch` can send any header, and a subprotocol travels in
 * one. So this path `POST`s the credential to the ticket endpoint and opens
 * the socket with the issued ticket as a subprotocol, which the server
 * echoes — a browser fails the handshake unless it is echoed.
 *
 * ACP leaves authentication to be "layered on top via HTTP headers, query
 * parameters, or WebSocket subprotocols": it defines neither this exchange
 * nor any name in it. So every name is the connection's to configure
 * (`TicketExchange`): where the ticket endpoint is, where the ticket sits
 * in its answer, and the subprotocol prefix the ticket travels under. The
 * dialog starts them at the values of [acp-demux](https://github.com/sparkprime/acp-demux),
 * so a connection to one changes none of them; another server that speaks
 * the same exchange under other names edits them in the dialog's Advanced
 * section (`docs/decisions/ticket-exchange.md`).
 *
 * The credential is one of three (`TicketAuth`): a typed pair sent as HTTP
 * Basic, a shared key sent as the Bearer credential, or a bearer token
 * minted from a token endpoint the browser signs in to by its own means
 * (`token-endpoint.ts`). All three buy the same ticket.
 *
 * The ticket URL is derived from the WebSocket URL (same host, port and
 * path, `https` scheme, the endpoint setting appended), so the URL needs no
 * configuring even behind a path-mounting proxy; an endpoint setting that is
 * itself an `http(s)` URL is used as it stands, for a server whose ticket
 * endpoint lives elsewhere, and an empty one posts to the connection's own
 * path. A ticket works exactly
 * once and expires in seconds, so one is fetched per socket — never cached:
 * every call of the returned opener, including each of a negotiation's
 * retries, repeats fetch and connect.
 *
 * The socket is opened through `ws-transport.ts`'s `awaitSocketOpen`, so a
 * refused handshake fails the connect with a meaning (see `TicketFailure`)
 * that the caller shows as such, rather than as a bare dead socket.
 */
import type { Transport } from './transport';
import { readJsonPath } from './json-path';
import {
  TokenMintError,
  forgetMintedToken,
  mintedToken,
  type TokenEndpointConfig,
  type TokenMintFailure,
} from './token-endpoint';
import { awaitSocketOpen, openWebSocketTransport, socketTransport } from './ws-transport';

/** The names of a connection's ticket exchange, each used exactly as stored. */
export interface TicketExchange {
  /**
   * The endpoint `POST`ed to: a path appended to the connection URL's, a
   * whole `http(s)` URL, or empty for the connection's own path.
   */
  ticketEndpoint: string;
  /** The JSON path of the ticket in the endpoint's answer. */
  ticketJsonPath: string;
  /** What the ticket is appended to, to make the subprotocol offered; empty offers the bare ticket. */
  ticketSubprotocol: string;
}

/** acp-demux's names: what a new connection starts with, and what a stored one without names gets. */
export const DEFAULT_TICKET_EXCHANGE: TicketExchange = {
  ticketEndpoint: '/ticket',
  ticketJsonPath: 'ticket',
  ticketSubprotocol: 'acp-ticket.',
};

/**
 * How a connection proves itself to the ticket endpoint:
 *
 * - `basic` — a username and key (the dialog's password) as HTTP Basic;
 *   the username is optional and only checked when the operator set one.
 * - `shared-key` — one key typed whole, presented as the `Bearer`
 *   credential: the static token the minted flow has an endpoint for.
 * - `token-endpoint` — a bearer token minted from a URL the browser signs
 *   in to (`token-endpoint.ts`), sent as `Bearer` on the same request.
 */
export type TicketAuth =
  | { kind: 'basic'; username: string; key: string }
  | { kind: 'shared-key'; key: string }
  | ({ kind: 'token-endpoint' } & TokenEndpointConfig);

/**
 * Each failure of the ticket flow, with the one meaning the UI can state for
 * it. The runtime also reads a plain socket that never opened
 * (`SocketOpenError`, `ws-transport.ts`) as `unreachable`, the one kind the
 * two flows share:
 *
 * - `unreachable` — the ticket `fetch` threw: the server is unreachable, its
 *   certificate is not trusted in this browser yet (the dialog's and the
 *   rail's link to the server's own page is the remedy; a browser reports
 *   no reason, so none of the causes is detected), or it refused the
 *   exchange — which is all a browser can see of a standard backend, so
 *   the message carries the backend hint too;
 * - `wrong-credentials` — 401: a wrong typed secret, or a token the server
 *   rejects even after one re-mint;
 * - `not-allowed` — 403: the server does not admit this page's origin, or
 *   wants a `wss://` URL;
 * - `wrong-backend` — no ticket was issued, or the handshake did not echo
 *   the subprotocol: the server does not speak the exchange this connection
 *   is configured for, so its backend type or the Advanced names are wrong;
 * - `token-unreachable` — the token endpoint's `fetch` threw: the same three
 *   meanings as `unreachable`, about the endpoint instead of the server;
 * - `token-refused` — the token endpoint answered a refusal: the browser is
 *   not signed in to it, or it does not admit this page — sign-in there has
 *   to work without interaction;
 * - `token-malformed` — the endpoint answered, but no token at the
 *   configured path: a wrong URL, or wrong advanced paths.
 */
export type TicketFailure =
  | 'unreachable'
  | 'wrong-credentials'
  | 'not-allowed'
  | 'wrong-backend'
  | 'token-unreachable'
  | 'token-refused'
  | 'token-malformed';

/** A failure of the ticket flow, carrying its meaning. */
export class TicketError extends Error {
  constructor(
    readonly failure: TicketFailure,
    message: string,
    /** The ticket endpoint that was tried, when one was derived. */
    readonly ticketUrl: string | null = null,
  ) {
    super(message);
    this.name = 'TicketError';
  }
}

/**
 * The opener for a connection's sockets: the ticketed path when the
 * connection has a credential, the plain WebSocket of `ws-transport.ts`
 * (no subprotocol, no fetch) otherwise. A connection with the ticket
 * backend and no usable credential is a plain socket: a server that wants
 * none accepts it, and one that wants one rejects it at the handshake.
 */
export function transportOpener(
  url: string,
  auth: TicketAuth | null,
  exchange: TicketExchange,
): () => Promise<Transport> {
  if (auth && (auth.kind === 'token-endpoint' ? auth.tokenUrl : auth.key))
    return () => openTicketedTransport(url, auth, exchange);
  return () => openWebSocketTransport(url);
}

/**
 * The ticket endpoint setting as the dialog accepts it: empty, a path, or a
 * whole `http(s)` URL. Anything else that names a scheme is
 * refused, since a `fetch` to it could only fail.
 */
export function isValidTicketEndpoint(value: string): boolean {
  const endpoint = value.trim();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(endpoint)) return true;
  try {
    const protocol = new URL(endpoint).protocol;
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The subprotocol prefix setting as the dialog accepts it: empty or
 * characters a WebSocket subprotocol may contain — the HTTP token set. A browser throws on anything else when it opens the socket.
 */
export function isValidTicketSubprotocol(value: string): boolean {
  return /^[!#$%&'*+\-.^_`|~0-9A-Za-z]*$/.test(value.trim());
}

/**
 * The "trust this server's certificate" target: the server's own page, which
 * it serves exactly so a self-signed certificate can be accepted once — per
 * host and port — before this browser will open either the ticket fetch or
 * the socket. `wss://` only: a plain `ws://` endpoint has no certificate to
 * trust, so there is nothing to offer.
 */
export function certificateTrustUrl(wsUrl: string): string | null {
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== 'wss:') return null;
    return `https://${parsed.host}${parsed.pathname}`;
  } catch {
    return null;
  }
}

/**
 * The ticket endpoint for a WebSocket URL: same host, port and path, secure
 * scheme (plain for `ws:`), the endpoint setting appended — `wss://host/acp`
 * with `/ticket` becomes `https://host/acp/ticket`. A setting that is a whole
 * `http(s)` URL is the endpoint itself.
 */
function ticketUrlFor(wsUrl: string, endpoint: string): string | null {
  const setting = endpoint.trim();
  if (/^https?:\/\//i.test(setting)) return setting;
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return null;
    const scheme = parsed.protocol === 'wss:' ? 'https' : 'http';
    const path = parsed.pathname.replace(/\/+$/, '');
    const suffix = setting.replace(/^\/+/, '');
    return `${scheme}://${parsed.host}${path}${suffix && `/${suffix}`}`;
  } catch {
    return null;
  }
}

/** One ticketed socket: present the credential for a ticket, then open the WebSocket presenting it. */
async function openTicketedTransport(
  url: string,
  auth: TicketAuth,
  exchange: TicketExchange,
): Promise<Transport> {
  const ticketUrl = ticketUrlFor(url, exchange.ticketEndpoint);
  if (!ticketUrl) throw new Error(`Invalid agent URL: ${url} (expected ws:// or wss://)`);
  const ticket = await fetchTicket(ticketUrl, auth, exchange);
  const socket = await openTicketedSocket(url, ticket, ticketUrl, exchange);
  return socketTransport(socket);
}

/**
 * `POST` the credential, and take the single-use ticket it buys. A token the
 * server rejects may be stale — minted before a rotation this browser missed
 * — so one 401 drops the cached token and re-mints (the endpoint answers
 * silently; `token-endpoint.ts`) before asking once more: a second refusal
 * is the token the endpoint stands behind, and no retry can change it.
 */
async function fetchTicket(
  ticketUrl: string,
  auth: TicketAuth,
  exchange: TicketExchange,
): Promise<string> {
  let response = await postTicket(ticketUrl, await authorizationOf(auth));
  if (response.status === 401 && auth.kind === 'token-endpoint') {
    forgetMintedToken(auth.tokenUrl);
    response = await postTicket(ticketUrl, await authorizationOf(auth));
  }
  if (response.status === 401) {
    throw new TicketError(
      'wrong-credentials',
      auth.kind === 'basic'
        ? `Wrong username or password (401).`
        : `The server rejected the token (401).`,
      ticketUrl,
    );
  }
  if (response.status === 403) {
    throw new TicketError(
      'not-allowed',
      `The ticket request was refused (403): the server does not admit this page’s origin, or wants a wss:// URL.`,
      ticketUrl,
    );
  }
  if (!response.ok) {
    throw new TicketError(
      'wrong-backend',
      `The server answered ${response.status} without a ticket (${ticketUrl}): it probably does not speak this ticket exchange — check the backend type and the ticket settings under Advanced.`,
      ticketUrl,
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const jsonPath = exchange.ticketJsonPath.trim();
  const ticket = readJsonPath(body, jsonPath);
  if (typeof ticket !== 'string' || !ticket) {
    throw new TicketError(
      'wrong-backend',
      `The server did not answer a ticket (${ticketUrl}): expected JSON with a string at '${jsonPath}' — check the backend type and the ticket settings under Advanced.`,
      ticketUrl,
    );
  }
  return ticket;
}

/** One `POST` to the ticket endpoint, the credential as its `Authorization`. */
async function postTicket(ticketUrl: string, authorization: string): Promise<Response> {
  try {
    return await fetch(ticketUrl, { method: 'POST', headers: { Authorization: authorization } });
  } catch {
    // `fetch` throws `TypeError` when the request could not be made at all:
    // the server is unreachable, its certificate is not trusted — or it
    // refused the exchange (no CORS for this origin), which is all a browser
    // can observe of a server that does not speak this exchange.
    throw new TicketError(
      'unreachable',
      `Could not reach ${ticketUrl}: the server is unreachable, its certificate is not trusted in this browser yet, or it did not answer — check the backend type and the ticket endpoint.`,
      ticketUrl,
    );
  }
}

/** The `Authorization` header the ticket request carries for a credential. */
async function authorizationOf(auth: TicketAuth): Promise<string> {
  if (auth.kind === 'basic') return `Basic ${base64Utf8(`${auth.username}:${auth.key}`)}`;
  if (auth.kind === 'shared-key') return `Bearer ${auth.key}`;
  try {
    return `Bearer ${await mintedToken(auth)}`;
  } catch (err) {
    if (err instanceof TokenMintError)
      throw new TicketError(tokenFailureOf(err.failure), err.message);
    throw err;
  }
}

/** The ticket-flow meaning of a failed mint; the message passes through. */
function tokenFailureOf(failure: TokenMintFailure): TicketFailure {
  if (failure === 'unreachable') return 'token-unreachable';
  if (failure === 'refused') return 'token-refused';
  return 'token-malformed';
}

/**
 * Open the socket with the ticket as its subprotocol, and await the
 * handshake. A standard ACP WebSocket server does not echo the subprotocol,
 * so a browser fails the handshake — the clearest signal that the connection's
 * backend type, or the prefix it presents the ticket under, is wrong.
 */
async function openTicketedSocket(
  url: string,
  ticket: string,
  ticketUrl: string,
  exchange: TicketExchange,
): Promise<WebSocket> {
  const subprotocol = `${exchange.ticketSubprotocol.trim()}${ticket}`;
  return awaitSocketOpen(
    new WebSocket(url, [subprotocol]),
    () =>
      new TicketError(
        'wrong-backend',
        `The server did not complete the ticketed WebSocket handshake: it probably does not speak this ticket exchange (wrong backend type or subprotocol prefix), or it rejected the ticket.`,
        ticketUrl,
      ),
  );
}

/** `btoa` for any string: encode as UTF-8 first, as the server decodes it. */
function base64Utf8(value: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)));
}
