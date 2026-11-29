/**
 * A JSON-RPC 2.0 peer over a `Transport`, for both directions: requests the
 * client sends, and requests and notifications the agent sends. It knows
 * nothing about ACP methods; the protocol adapters register handlers for those.
 * Why this is our own code rather than the SDK's client API:
 * `docs/decisions/own-rpc-peer.md`.
 *
 * Timeouts are the caller's choice and there is no default. Short client
 * requests pass one; `session/prompt`, `session/load` and anything else that
 * can legitimately take hours pass none. Agent-initiated requests are never
 * timed out either, since a permission prompt may wait on the user for as long
 * as they like.
 *
 * Once the transport closes or the peer is disposed, the peer is finished: every
 * outstanding request is rejected with a `fatal` {@link RpcError} ("Connection
 * lost"), later requests are rejected the same way, and nothing reconnects. A
 * new socket needs a new peer.
 */
import type { AnyMessage, JsonRpcId, RpcNotification, RpcRequest } from './wire';
import { isNotification, isRequest, isResponse, RpcError, REQUEST_CANCELLED } from './wire';
import type { Transport } from './transport';

export type RequestHandler = (params: unknown, id: JsonRpcId) => unknown | Promise<unknown>;
export type NotificationHandler = (params: unknown) => void;
export type CancelledHandler = (id: JsonRpcId) => void;

export interface RpcRequestOptions {
  /** Milliseconds before the request is rejected locally; `0` or unset means never. */
  timeoutMs?: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (err: RpcError) => void;
  timer: ReturnType<typeof setTimeout> | null;
  method: string;
}

interface InboundRequest {
  method: string;
  params: unknown;
  settle: (response: AnyMessage) => void;
}

export class RpcPeer {
  private nextId = 1;
  private readonly pending = new Map<JsonRpcId, PendingRequest>();
  private readonly requestHandlers = new Map<string, RequestHandler>();
  private readonly notificationHandlers = new Map<string, NotificationHandler>();
  private readonly cancelHandlers: CancelledHandler[] = [];
  /** Agent-initiated requests we are currently processing (by id). */
  private readonly inbound = new Map<JsonRpcId, InboundRequest>();
  private readonly closeHandlers: ((err: Error | null) => void)[] = [];
  private stopped = false;
  private readLoop: Promise<void> | null = null;

  constructor(private readonly transport: Transport) {
    this.readLoop = this.run();
  }

  /** Resolves when the underlying transport has closed. */
  get closed(): Promise<void> {
    return this.transport.closed;
  }

  /**
   * A timed-out request is rejected with a non-fatal error and forgotten; a
   * response that arrives afterwards is dropped.
   */
  request<T = unknown>(
    method: string,
    params?: unknown,
    options: RpcRequestOptions = {},
  ): Promise<T> {
    if (this.stopped) {
      return Promise.reject(new RpcError(-32000, 'Connection lost', undefined, true));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timeoutMs = options.timeoutMs ?? 0;
      let timer: ReturnType<typeof setTimeout> | null = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new RpcError(-32000, `${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, method });
      this.transport.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.stopped) return;
    this.transport.send({ jsonrpc: '2.0', method, params });
  }

  onRequest(method: string, handler: RequestHandler): void {
    this.requestHandlers.set(method, handler);
  }

  onNotification(method: string, handler: NotificationHandler): void {
    this.notificationHandlers.set(method, handler);
  }

  /** Notifies when the peer withdraws a request it sent us (`$/cancel_request`). */
  onRequestCancelled(handler: CancelledHandler): void {
    this.cancelHandlers.push(handler);
  }

  /** `err` is the read failure that ended the peer; `null` for a clean close or `dispose()`. */
  onClose(handler: (err: Error | null) => void): void {
    this.closeHandlers.push(handler);
  }

  /** Stop processing, fail all outstanding requests, and close the transport. */
  dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.failAllPending(new RpcError(-32000, 'Connection lost', undefined, true));
    for (const handler of this.closeHandlers) handler(null);
    this.transport.close();
  }

  private async run(): Promise<void> {
    try {
      for await (const message of this.transport.messages) {
        if (this.stopped) return;
        this.dispatch(message);
      }
      this.handleTransportClosed(null);
    } catch (err) {
      this.handleTransportClosed(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private handleTransportClosed(err: Error | null): void {
    if (this.stopped) return;
    this.stopped = true;
    this.failAllPending(new RpcError(-32000, 'Connection lost', undefined, true));
    for (const handler of this.closeHandlers) handler(err);
  }

  private failAllPending(error: RpcError): void {
    for (const [, pending] of this.pending) {
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  private dispatch(message: AnyMessage): void {
    if (isResponse(message)) {
      const pending = this.pending.get(message.id);
      if (!pending) return; // response to a cancelled/timed-out request
      this.pending.delete(message.id);
      if (pending.timer) clearTimeout(pending.timer);
      if ('error' in message) {
        pending.reject(new RpcError(message.error.code, message.error.message, message.error.data));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    if (isNotification(message)) {
      this.handleNotification(message);
      return;
    }
    if (isRequest(message)) {
      void this.handleRequest(message);
      return;
    }
    // Not valid JSON-RPC 2.0 (e.g. a batch). Ignore.
  }

  private handleNotification(message: RpcNotification): void {
    if (message.method === '$/cancel_request') {
      const requestId = (message.params as { requestId?: JsonRpcId } | undefined)?.requestId;
      if (requestId !== undefined && requestId !== null) {
        this.cancelInbound(requestId);
      }
      return;
    }
    const handler = this.notificationHandlers.get(message.method);
    if (handler) {
      try {
        handler(message.params);
      } catch (err) {
        console.error(`[rpc] notification handler for ${message.method} failed`, err);
      }
    }
  }

  private cancelInbound(id: JsonRpcId): void {
    const request = this.inbound.get(id);
    if (request) {
      this.inbound.delete(id);
      // Answer a withdrawn request with the cancellation error so the peer's
      // outstanding request is settled (JSON-RPC requires a response).
      request.settle({
        jsonrpc: '2.0',
        id,
        error: { code: REQUEST_CANCELLED, message: 'Request cancelled' },
      });
    }
    for (const handler of this.cancelHandlers) handler(id);
  }

  private async handleRequest(message: RpcRequest): Promise<void> {
    const handler = this.requestHandlers.get(message.method);
    const settle = (response: AnyMessage) => this.transport.send(response);
    if (!handler) {
      settle({
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: `Method not found: ${message.method}` },
      });
      return;
    }
    this.inbound.set(message.id, { method: message.method, params: message.params, settle });
    try {
      const result = await handler(message.params, message.id);
      if (!this.inbound.has(message.id)) return; // cancelled while processing
      this.inbound.delete(message.id);
      settle({ jsonrpc: '2.0', id: message.id, result: result ?? null });
    } catch (err) {
      if (!this.inbound.has(message.id)) return; // cancelled while processing
      this.inbound.delete(message.id);
      const error =
        err instanceof RpcError
          ? { code: err.code, message: err.message, data: err.data }
          : { code: -32603, message: err instanceof Error ? err.message : String(err) };
      settle({ jsonrpc: '2.0', id: message.id, error });
    }
  }
}
