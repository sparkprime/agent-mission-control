/**
 * The acp-demux `Transport`: one shared key exchanged for a single-use
 * ticket, the ticket presented as a WebSocket subprotocol. A browser cannot
 * put an `Authorization` header on a WebSocket, but `fetch` can send any
 * header, and a subprotocol travels in one. So this path `POST`s the key as
 * HTTP Basic to the server’s ticket endpoint and opens the socket with the
 * issued ticket as the `acp-ticket.<value>` subprotocol, which the server
 * echoes — a browser fails the handshake unless it is echoed.
 *
 * The ticket URL is derived from the WebSocket URL (same host, port and path,
 * `https` scheme, `/ticket` appended), so there is nothing to configure,
 * including behind a path-mounting proxy. A ticket works exactly once and
 * expires in seconds, so one is fetched per socket — never cached: every
 * call of the returned opener, including each of a negotiation’s retries,
 * repeats fetch and connect.
 *
 * The socket is opened through `ws-transport.ts`’s `awaitSocketOpen`, so a
 * refused handshake fails the connect with a meaning (see `TicketFailure`)
 * that the caller shows as such, rather than as a bare dead socket.
 */
import type { Transport } from './transport';
import { awaitSocketOpen, openWebSocketTransport, socketTransport } from './ws-transport';

/** The prefix of the subprotocol a ticket travels as; the server echoes it. */
export const TICKET_SUBPROTOCOL = 'acp-ticket.';

/** HTTP Basic credentials for the ticket request; the key is the secret (the dialog calls it the password). */
export interface TicketCredentials {
  /** Optional: the server’s key is the password; a username is only checked when the operator set one. */
  username: string;
  key: string;
}

/**
 * Each failure of the ticket flow, with the one meaning the UI can state for
 * it. The runtime also reads a plain socket that never opened
 * (`SocketOpenError`, `ws-transport.ts`) as `unreachable`, the one kind the
 * two flows share:
 *
 * - `unreachable` — `fetch` threw: the server is unreachable, its
 *   certificate is not trusted in this browser yet (the dialog's and the
 *   rail's link to the server's own page is the remedy; a browser reports
 *   no reason, so none of the causes is detected), or it refused the
 *   exchange — which is all a browser can see of a standard backend, so
 *   the message carries the backend hint too;
 * - `wrong-credentials` — 401: wrong username or password;
 * - `not-allowed` — 403: this page’s origin is not on the server’s
 *   `--allow-origin` list, or the URL is plain `ws://` (tickets are
 *   `wss`-only);
 * - `wrong-backend` — no ticket was issued, or the handshake did not echo
 *   the subprotocol: the backend is not an acp-demux server, so the
 *   connection’s backend type is wrong.
 */
export type TicketFailure = 'unreachable' | 'wrong-credentials' | 'not-allowed' | 'wrong-backend';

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
 * The opener for a connection’s sockets: the ticketed path when the
 * connection has credentials, the plain WebSocket of `ws-transport.ts`
 * (no subprotocol, no fetch) otherwise. A connection with the acp-demux
 * backend and no key is a plain socket: a server without a key accepts it,
 * and one with a key rejects it at the handshake.
 */
export function transportOpener(
  url: string,
  credentials: TicketCredentials | null,
): () => Promise<Transport> {
  if (credentials && credentials.key) return () => openTicketedTransport(url, credentials);
  return () => openWebSocketTransport(url);
}

/**
 * The "trust this server’s certificate" target: the server’s own page, which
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

/** One ticketed socket: fetch a ticket, then open the WebSocket presenting it. */
async function openTicketedTransport(
  url: string,
  credentials: TicketCredentials,
): Promise<Transport> {
  const ticketUrl = ticketUrlFor(url);
  if (!ticketUrl) throw new Error(`Invalid agent URL: ${url} (expected ws:// or wss://)`);
  const ticket = await fetchTicket(ticketUrl, credentials);
  const socket = await openTicketedSocket(url, ticket, ticketUrl);
  return socketTransport(socket);
}

/** `POST` the key as HTTP Basic, and take the single-use ticket it buys. */
async function fetchTicket(ticketUrl: string, credentials: TicketCredentials): Promise<string> {
  const authorization = `Basic ${base64Utf8(`${credentials.username}:${credentials.key}`)}`;
  let response: Response;
  try {
    response = await fetch(ticketUrl, {
      method: 'POST',
      headers: { Authorization: authorization },
    });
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
  if (response.status === 401) {
    throw new TicketError('wrong-credentials', `Wrong username or password (401).`, ticketUrl);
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

/**
 * Open the socket with the ticket as its subprotocol, and await the
 * handshake. A standard ACP WebSocket server does not echo the subprotocol,
 * so a browser fails the handshake — the clearest signal that the connection’s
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
