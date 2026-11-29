/**
 * Minimal JSON-RPC 2.0 wire types, structurally compatible with
 * `@agentclientprotocol/sdk`'s `AnyMessage` so SDK streams carry them as they
 * are, plus the error codes ACP uses. Payloads (`params`, `result`, `data`) stay
 * `unknown`: the adapters in `core/acp/protocol` read them defensively.
 */
export type JsonRpcId = number | string | null;

export interface RpcRequest {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: unknown;
}
export interface RpcNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}
interface RpcSuccessResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
}
interface RpcErrorResponse {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: { code: number; message: string; data?: unknown };
}
export type RpcResponse = RpcSuccessResponse | RpcErrorResponse;
export type AnyMessage = RpcRequest | RpcNotification | RpcResponse;

export function isResponse(m: AnyMessage): m is RpcResponse {
  return 'id' in m && ('result' in m || 'error' in m);
}

export function isRequest(m: AnyMessage): m is RpcRequest {
  return 'method' in m && 'id' in m;
}

export function isNotification(m: AnyMessage): m is RpcNotification {
  return 'method' in m && !('id' in m);
}

/**
 * A JSON-RPC error. `fatal` marks a failure of the connection itself (the
 * socket is gone) as opposed to an answer from the agent or a local timeout.
 */
export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
    public data?: unknown,
    public fatal = false,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

export const REQUEST_CANCELLED = -32800;
