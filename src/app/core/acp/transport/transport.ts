/**
 * The seam between the protocol layer and a socket. `RpcPeer` is written
 * against this interface, so anything that can carry JSON-RPC messages can
 * stand in for the WebSocket; `ws-transport.ts` provides the only real one.
 */
import type { AnyMessage } from './wire';

/** A transport carries JSON-RPC messages to and from one agent endpoint. */
export interface Transport {
  /** Queue a message for sending. Never throws; failures surface via `closed`. */
  send(message: AnyMessage): void;
  /** Incoming messages, in order. Ends when the transport closes. */
  messages: AsyncIterable<AnyMessage>;
  /** Resolves when the transport has closed. Rejects never. */
  closed: Promise<void>;
  /** Close the transport from this side. */
  close(): void;
}
