/**
 * The browser WebSocket `Transport`: a socket this file opens itself, one
 * JSON-RPC message per text frame. Opening the socket here — awaiting the
 * handshake — is what makes a socket that never opened this file's failure
 * (`SocketOpenError`) instead of the read loop's "Connection lost", which is
 * for a socket that opened and then dropped: a `wss://` endpoint whose
 * certificate this browser has not accepted yet looks exactly like an
 * unreachable one until something waits for the handshake.
 *
 * Browser constraints on the URLs it can open:
 * - A page served over `https://` can only open `wss://` (mixed content).
 *   `localhost` is generally exempt in Chromium and Firefox; Safari treats
 *   `ws://localhost` from an `https://` page differently.
 * - `wss://` with a self-signed certificate fails until the user has trusted
 *   the certificate in the browser. That is not something the app can work
 *   around.
 * - Chromium's Local Network Access rules may show a permission prompt when a
 *   page served from a public origin connects to `localhost` or a
 *   private-network address. Serving the app locally avoids it.
 * - `npm start` serves over plain `http://localhost:4200`, so `ws://` works
 *   in development.
 */
import type { AnyMessage } from './wire';
import type { Transport } from './transport';

const SUPPORTED_SCHEMES = ['ws:', 'wss:'];

/** Is this a `ws://` URL to a non-loopback host? The connection form uses it to warn; it never blocks. */
export function isInsecureNonLoopback(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'ws:') return false;
    const host = parsed.hostname;
    return !(host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]');
  } catch {
    return false;
  }
}

export function isValidConnectionUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return SUPPORTED_SCHEMES.includes(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * A `ws://`/`wss://` endpoint whose socket never opened: the handshake was
 * refused or failed. A browser reports no reason for it (the `error` event
 * carries nothing), so the message names the causes worth trying, and the
 * runtime reads the failure as `TicketFailure` `'unreachable'` — the one a
 * retry can outlast, and the one a `wss://` certificate can hide behind,
 * which `certificateTrustLink` answers with the server's own page.
 */
export class SocketOpenError extends Error {
  constructor(
    message: string,
    /** The endpoint that would not open. */
    readonly url: string,
  ) {
    super(message);
    this.name = 'SocketOpenError';
  }
}

/** What a socket that never opened can mean, by scheme: only `wss://` can be a certificate this browser has not accepted. */
function openFailureMessage(url: string): string {
  try {
    if (new URL(url).protocol === 'wss:') {
      return `Could not open ${url}: the server is unreachable, or its certificate is not trusted in this browser yet.`;
    }
  } catch {
    // fall through to the plain message
  }
  return `Could not open ${url}: the server is unreachable, or the browser refused the connection (mixed content from an https page, or a local-network permission).`;
}

/**
 * Await a socket's open handshake. `onFailure` builds the error a socket that
 * never opened throws — one per failure — so a connect that never reached a
 * socket fails with its own meaning instead of the read loop's "Connection
 * lost". The ticketed path of `acp-demux-transport.ts` uses the same wait for
 * its own refusal meanings.
 */
export async function awaitSocketOpen(
  socket: WebSocket,
  onFailure: () => Error,
): Promise<WebSocket> {
  const failure = await new Promise<Error | null>((resolve) => {
    const done = (error: Error | null) => {
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('error', onFail);
      socket.removeEventListener('close', onFail);
      resolve(error);
    };
    const onOpen = () => done(null);
    const onFail = () => done(onFailure());
    socket.addEventListener('open', onOpen);
    socket.addEventListener('error', onFail);
    socket.addEventListener('close', onFail);
  });
  if (failure) {
    try {
      socket.close();
    } catch {
      // already dead
    }
    throw failure;
  }
  return socket;
}

/** Opens a transport to `url` (`ws:` or `wss:`; anything else throws). */
export async function openWebSocketTransport(url: string): Promise<Transport> {
  if (!isValidConnectionUrl(url)) {
    throw new Error(`Invalid agent URL: ${url} (expected ws:// or wss://)`);
  }
  const socket = await awaitSocketOpen(
    new WebSocket(url),
    () => new SocketOpenError(openFailureMessage(url), url),
  );
  return socketTransport(socket);
}

/**
 * An open `WebSocket` as a `Transport`: one JSON-RPC message per text frame,
 * the framing `transport/README.md` assumes. The socket is open by contract
 * (awaited in `awaitSocketOpen`), so `send` needs no buffering, and frames
 * after close are dropped — the peer fails its requests through `closed`,
 * never through `send`.
 */
export function socketTransport(socket: WebSocket): Transport {
  const queue: AnyMessage[] = [];
  let notify: (() => void) | null = null;
  let ended = false;
  let closedResolve: () => void;
  const closed = new Promise<void>((resolve) => (closedResolve = resolve));

  socket.addEventListener('message', (event) => {
    if (ended) return;
    // Anything that is not a JSON-RPC message (a binary frame, say) is
    // dropped: the far side is assumed to speak the framing above.
    try {
      queue.push(JSON.parse(String(event.data)) as AnyMessage);
    } catch {
      return;
    }
    notify?.();
  });
  const onClosed = () => {
    ended = true;
    closedResolve();
    notify?.();
  };
  socket.addEventListener('close', onClosed);
  socket.addEventListener('error', () => {
    /* 'close' follows */
  });

  const messages = {
    async *[Symbol.asyncIterator]() {
      while (true) {
        while (queue.length > 0) yield queue.shift()!;
        if (ended) return;
        await new Promise<void>((resolve) => {
          notify = () => {
            notify = null;
            resolve();
          };
        });
      }
    },
  };

  return {
    send(message) {
      if (socket.readyState !== WebSocket.OPEN) return;
      socket.send(JSON.stringify(message));
    },
    messages,
    closed: closed.then(() => undefined),
    close() {
      try {
        socket.close();
      } catch {
        // already closed
      }
    },
  };
}
