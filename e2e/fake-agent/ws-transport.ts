import type { RawData, WebSocket } from 'ws';

/**
 * An adapter from a `ws` socket to raw text frames. No JSON parsing happens
 * here: `wire.ts` parses and logs each frame itself, so what flows through
 * is exactly what the socket carried.
 */

export interface RawTransport {
  /** Queue a raw text frame for sending. Never throws. */
  sendRaw(text: string): void;
  /**
   * Raw text frames, in order, ending when the socket closes. Unused today:
   * `server.ts` feeds frames to the wire from the socket's `message` event.
   */
  frames: AsyncIterable<string>;
  /** Resolves when the socket has closed. */
  closed: Promise<void>;
  /** Close the socket from the agent side. */
  close(): void;
}

/** `ws` delivers text frames as Buffer, ArrayBuffer or Buffer[]. */
export function rawToText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return Buffer.from(data as Uint8Array).toString('utf8');
}

export function wsRawTransport(socket: WebSocket): RawTransport {
  const queue: string[] = [];
  let notify: (() => void) | null = null;
  let ended = false;
  let closedResolve: (() => void) | null = null;
  const closed = new Promise<void>((resolve) => {
    closedResolve = resolve;
  });

  socket.on('message', (data) => {
    if (ended) return;
    queue.push(rawToText(data));
    if (queue.length === 1) notify?.();
  });
  const onClosed = () => {
    if (ended) return;
    ended = true;
    closedResolve?.();
    notify?.();
  };
  socket.on('close', onClosed);
  socket.on('error', () => {
    /* 'close' always follows */
  });

  const frames = {
    async *[Symbol.asyncIterator](): AsyncGenerator<string> {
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
    sendRaw(text) {
      if (socket.readyState === socket.OPEN) socket.send(text);
    },
    frames,
    closed,
    close() {
      try {
        socket.close();
      } catch {
        // already closed
      }
    },
  };
}
