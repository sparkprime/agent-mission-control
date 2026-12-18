# Our own JSON-RPC peer and WebSocket transport, no ACP SDK

## Context

The official `@agentclientprotocol/sdk` offers a WebSocket stream (`createWebSocketStream`, a readable/writable pair of JSON-RPC messages over a `WebSocket`) and a typed client layer. The typed layer is callback-scoped: you register handlers, then run all your work inside `connectWith(stream, async (ctx) => ...)`, calling methods through typed constants. The SDK ships separate entry points for ACP v1 and for the v2 draft, and the typed layer is different in each.

Mission Control needs the opposite shape:

- **The version is learned after the socket is open.** `negotiate` (`protocol/negotiate.ts`) sends a v2-shaped `initialize`, and may abandon that socket and send a v1-shaped one on a fresh socket. Nothing can be typed to one version before the answer arrives.
- **The connection is long-lived and used from many places.** One `RpcPeer` is held for as long as the socket lives, and the adapters, stores and UI issue requests on it (list, open, prompt, set config) from unrelated places, with per-call timeouts or none (`session/prompt` can take hours).
- **The socket is opened by us, in more than one way.** `transport/ws-transport.ts` awaits the handshake so a socket that never opened is a `SocketOpenError`, distinct from a connection that dropped, and `transport/acp-demux-transport.ts` opens a ticketed socket with a subprotocol. Both end in `socketTransport`, which turns an open socket into the `Transport` the peer reads.
- **Payloads are untrusted JSON.** The adapters read `params` and `result` as `unknown` and keep fields they do not recognise (`transport/wire.ts`), rather than have a typed layer reject or drop them.

## Decision

Use no code from the ACP SDK. The JSON-RPC peer (`transport/rpc-peer.ts`, a couple of hundred lines) and the WebSocket transport (`transport/ws-transport.ts`) are our own. The peer does request/response correlation, optional per-request timeouts, request and notification handlers for both directions, `$/cancel_request`, and failing every outstanding request when the socket closes. `transport/wire.ts` declares the few JSON-RPC types they need. The package has no SDK dependency.

The version split is handled once, by our adapters (`protocol/v1.ts`, `protocol/v2.ts`), which see plain JSON.

## Alternatives considered

- **Use the SDK's `client().connectWith(...)`.** Its callback scope fits a script that runs one workflow, not a long-lived connection used from many places. It would also tie the app to whichever of the SDK's v1 or v2 typed layers we picked, while the point of the negotiation step is to not know the version up front. A callback-scoped API could be wrapped into a retained handle, but the wrapper would be about the size of the peer it replaces.
- **Use the SDK's typed layer only for types.** Type-only imports of both entry points cost nothing at runtime, but they describe a strict wire format. The adapters deliberately accept anything and preserve what they do not recognise, so a strict type would be a promise nothing checks.
- **Use only the SDK's WebSocket stream.** It would spare the transport's framing code, but the app needs to own opening the socket: the awaited handshake and `SocketOpenError`, and the ticketed subprotocol socket of `acp-demux-transport.ts`. The framing that remains is one message per text frame (`socketTransport`), and the `Transport` interface keeps the peer independent of how the socket was opened. Taking the stream would add a dependency for the part that is already the app's own.
