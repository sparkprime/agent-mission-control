/**
 * The acp-demux `Transport`: a credential exchanged for a single-use ticket
 * at the server's `/ticket`, the ticket presented as a WebSocket
 * subprotocol. A browser cannot put an `Authorization` header on a
 * WebSocket, but `fetch` can send any header, and a subprotocol travels in
 * one. So this path `POST`s the credential to the ticket endpoint and opens
 * the socket with the issued ticket as the `acp-ticket.<value>`
 * subprotocol, which the server echoes — a browser fails the handshake
 * unless it is echoed.
 *
 * The credential is one of three (`TicketAuth`): a typed pair sent as HTTP
 * Basic, a shared key sent as the Bearer credential, or a bearer token
 * minted from a token endpoint the browser signs in to by its own means
 * (`token-endpoint.ts`). All three buy the same ticket.
 *
 * The ticket URL is derived from the WebSocket URL (same host, port and
 * path, `https` scheme, `/ticket` appended), so there is nothing to
 * configure, including behind a path-mounting proxy. A ticket works exactly
 * once and expires in seconds, so one is fetched per socket — never cached:
 * every call of the returned opener, including each of a negotiation's
 * retries, repeats fetch and connect.
 *
 * The socket is opened through `ws-transport.ts`'s `awaitSocketOpen`, so a
 * refused handshake fails the connect with a meaning (see `TicketFailure`)
 * that the caller shows as such, rather than as a bare dead socket.
 */
import type { Transport } from './transport';
import {
  TokenMintError,
  forgetMintedToken,
  mintedToken,
  type TokenEndpointConfig,
  type TokenMintFailure,
} from './token-endpoint';
import { awaitSocketOpen, openWebSocketTransport, socketTransport } from './ws-transport';

/** The prefix of the subprotocol a ticket travels as; the server echoes it. */
export const TICKET_SUBPROTOCOL = 'acp-ticket.';

/**
 * How a connection proves itself to the acp-demux ticket endpoint:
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
 * - `not-allowed` — 403: this page's origin is not on the server's
 *   `--allow-origin` list, or the URL is plain `ws://` (tickets are
 *   `wss`-only);
 * - `wrong-backend` — no ticket was issued, or the handshake did not echo
 *   the subprotocol: the backend is not an acp-demux server, so the
 *   connection's backend type is wrong;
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
 * (no subprotocol, no fetch) otherwise. A connection with the acp-demux
 * backend and no usable credential is a plain socket: a server that wants
 * none accepts it, and one that wants one rejects it at the handshake.
 */
export function transportOpener(url: string, auth: TicketAuth | null): () => Promise<Transport> {
  if (auth && (auth.kind === 'token-endpoint' ? auth.tokenUrl : auth.key))
    return () => openTicketedTransport(url, auth);
  return () => openWebSocketTransport(url);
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
 * scheme (plain for `ws:`), `/ticket` appended — `wss://host/acp` becomes
 * `https://host/acp/ticket`, matching the server's own derivation.
 */
function ticketUrlFor(wsUrl: string): string | null {
  try {
    const parsed = new URL(wsUrl);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return null;
    const scheme = parsed.protocol === 'wss:' ? 'https' : 'http';
    const path = parsed.pathname.replace(/\/+$/, '');
    return `${scheme}://${parsed.host}${path}/ticket`;
  } catch {
    return null;
  }
}

/** One ticketed socket: present the credential for a ticket, then open the WebSocket presenting it. */
async function openTicketedTransport(url: string, auth: TicketAuth): Promise<Transport> {
  const ticketUrl = ticketUrlFor(url);
  if (!ticketUrl) throw new Error(`Invalid agent URL: ${url} (expected ws:// or wss://)`);
  const ticket = await fetchTicket(ticketUrl, auth);
  const socket = await openTicketedSocket(url, ticket, ticketUrl);
  return socketTransport(socket);
}

/**
 * `POST` the credential, and take the single-use ticket it buys. A token the
 * server rejects may be stale — minted before a rotation this browser missed
 * — so one 401 drops the cached token and re-mints (the endpoint answers
 * silently; `token-endpoint.ts`) before asking once more: a second refusal
 * is the token the endpoint stands behind, and no retry can change it.
 */
async function fetchTicket(ticketUrl: string, auth: TicketAuth): Promise<string> {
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
      `The ticket request was refused (403): this page’s origin is not on the server’s --allow-origin list, or the URL is plain ws:// (tickets are wss-only).`,
      ticketUrl,
    );
  }
  if (!response.ok) {
    throw new TicketError(
      'wrong-backend',
      `The server answered ${response.status} without a ticket (${ticketUrl}): it is probably not an acp-demux server — check the backend type.`,
      ticketUrl,
    );
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  const ticket = (body as { ticket?: unknown } | null)?.ticket;
  if (typeof ticket !== 'string' || !ticket) {
    throw new TicketError(
      'wrong-backend',
      `The server did not answer a ticket (${ticketUrl}): it is probably not an acp-demux server — check the backend type.`,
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
    // can observe of a backend that is not acp-demux.
    throw new TicketError(
      'unreachable',
      `Could not reach ${ticketUrl}: the server is unreachable, its certificate is not trusted in this browser yet, or it did not answer — check the backend type.`,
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
 * backend type is wrong.
 */
async function openTicketedSocket(
  url: string,
  ticket: string,
  ticketUrl: string,
): Promise<WebSocket> {
  const subprotocol = `${TICKET_SUBPROTOCOL}${ticket}`;
  return awaitSocketOpen(
    new WebSocket(url, [subprotocol]),
    () =>
      new TicketError(
        'wrong-backend',
        `The server did not complete the ticketed WebSocket handshake: it is probably not an acp-demux backend (wrong backend type), or it rejected the ticket.`,
        ticketUrl,
      ),
  );
}

/** `btoa` for any string: encode as UTF-8 first, as the server decodes it. */
function base64Utf8(value: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)));
}
