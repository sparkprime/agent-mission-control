/**
 * The browser WebSocket `Transport`: the SDK's `createWebSocketStream`
 * (browser global `WebSocket`, one JSON-RPC message per text frame) adapted to
 * our interface. This is the only place the app imports the SDK at runtime.
 *
 * Browser constraints on the URLs it can open:
 * - A page served over `https://` can only open `wss://` (mixed content).
 *   `localhost` is generally exempt in Chromium and Firefox; Safari treats
 *   `ws://localhost` from an `https://` page differently.
 * - `wss://` with a self-signed certificate fails until the user has trusted
 *   the certificate in the browser. That is not something the app can work around.
 * - Chromium's Local Network Access rules may show a permission prompt when a
 *   page served from a public origin connects to `localhost` or a
 *   private-network address. Serving the app locally avoids it.
 * - `npm start` serves over plain `http://localhost:4200`, so `ws://` works
 *   in development.
 */
import { createWebSocketStream } from '@agentclientprotocol/sdk/experimental/ws-client';
import type { AnyMessage } from './wire';
import type { Transport } from './transport';

/** Structural subset of the SDK's `Stream` (readable/writable of messages). */
interface StreamLike {
  readable: ReadableStream<AnyMessage>;
  writable: WritableStream<AnyMessage>;
}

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

/** Opens a transport to `url` (`ws:` or `wss:`; anything else throws). */
export async function openWebSocketTransport(url: string): Promise<Transport> {
  if (!isValidConnectionUrl(url)) {
    throw new Error(`Invalid agent URL: ${url} (expected ws:// or wss://)`);
  }
  // `protocols: []` is not cosmetic: the SDK passes `options.protocols`
  // straight to `new WebSocket(url, protocols, {headers})`, and when that
  // third argument makes the protocols argument "present", Chrome converts
  // `undefined` into a literal "undefined" subprotocol request. Servers that
  // don't echo a requested subprotocol (websocketd, ws, …) then fail the
  // handshake with 1006. An explicit empty list omits the header.
  const stream: StreamLike = createWebSocketStream<AnyMessage>(url, { protocols: [] });
  return streamTransport(stream);
}

/** Adapts an SDK `Stream` (readable/writable of messages) to our `Transport`. */
function streamTransport(stream: StreamLike): Transport {
  let closedResolve: () => void;
  const closed = new Promise<void>((resolve) => (closedResolve = resolve));
  let reader: ReadableStreamDefaultReader<AnyMessage> | null = null;
  /** One persistent writer; see `send` for why. */
  let writer: WritableStreamDefaultWriter<AnyMessage> | null = null;
  let closedNotified = false;

  const notifyClosed = () => {
    if (!closedNotified) {
      closedNotified = true;
      closedResolve();
    }
  };

  const messages = {
    async *[Symbol.asyncIterator]() {
      reader = stream.readable.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) yield value;
        }
      } finally {
        notifyClosed();
      }
    },
  };

  return {
    send(message) {
      // One persistent writer: taking a writer per send races two
      // `getWriter()` calls (the lock is only released in a microtask) and
      // the second throws "WritableStream is locked" — seen when a replay's
      // notifications are still flushing while the next request is sent on
      // the same socket. A single writer is the stream's intended use.
      if (!writer) writer = stream.writable.getWriter();
      void writer.write(message).catch(() => undefined);
    },
    messages,
    closed: closed.then(() => undefined),
    close() {
      try {
        void reader?.cancel();
        if (writer) {
          const release = writer;
          writer = null;
          void release.releaseLock?.();
        }
        void stream.writable.close().catch(() => undefined);
      } catch {
        // already closed
      }
      notifyClosed();
    },
  };
}
