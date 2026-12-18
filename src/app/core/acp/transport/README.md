# core/acp/transport

Gets JSON-RPC messages between the app and one agent endpoint, and nothing more. It knows no ACP methods and nothing of the model; `protocol/` builds on it.

- `transport.ts` is the interface: send, an ordered message stream, a `closed` promise.
- `ws-transport.ts` implements it over a browser WebSocket, opening the socket itself so a socket that never opened is the opener's stated failure (`SocketOpenError`), and holds `socketTransport`, the open-socket→`Transport` adapter both transports use.
- `acp-demux-transport.ts` implements it for an [acp-demux](https://github.com/sparkprime/acp-demux) server: the credential-for-ticket exchange and the ticketed socket, plus the opener that picks between it and the plain WebSocket.
- `token-endpoint.ts` is the browser-sign-in mint behind the exchange's bearer half: one token per endpoint URL, held for its stated lifetime, never persisted.
- `rpc-peer.ts` turns a `Transport` into request/response and notification handling for both directions.
- `wire.ts` holds the JSON-RPC types and the error codes.

## What it assumes about the far side

- One JSON-RPC 2.0 message per WebSocket text frame. This is the framing of ACP's WebSocket transport and of the common stdio-to-WebSocket wrappers. Batches are not supported.
- The URL is enough to connect. A credential has to be in the URL (query string) or a WebSocket subprotocol, because a browser cannot set custom headers on a WebSocket. There is no header-based auth. The acp-demux path is the worked example of the subprotocol route: `fetch` (which can send any header) exchanges the credential for a one-time ticket at the server's `/ticket`, derived from the connection URL, and the socket presents it as the `acp-ticket.*` subprotocol. The credential is a typed pair as HTTP Basic, a shared key presented whole as Bearer, or a token minted from a token endpoint the browser signs in to by its own means (`token-endpoint.ts`; the dialog's Authentication select picks which). A ticket is fetched per socket and never cached — see `acp-demux-transport.ts`.
- What keeps the agent process alive is the server's business. A server that keeps one agent running behind many sockets lets a reload or a closed tab leave a running turn alone; a wrapper that spawns an agent per socket does not. Either works, because nothing here assumes a socket outlives anything.

## Sockets are disposable

A transport is never repaired. When it closes, the `RpcPeer` over it fails every outstanding request and is finished; a new connection means a new transport and a new peer. Re-initialising and recovering session state is `core/state`'s job, and it is safe to do so because the agent, not the socket, holds the state.
