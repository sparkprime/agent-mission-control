# Our own RpcPeer instead of the SDK's client API

## Context

The official `@agentclientprotocol/sdk` offers two things: a transport (`createWebSocketStream`, a readable/writable pair of JSON-RPC messages over a browser `WebSocket`) and a typed client layer. The typed layer is callback-scoped: you register handlers, then run all your work inside `connectWith(stream, async (ctx) => ...)`, calling methods through typed constants. The SDK ships separate entry points for ACP v1 (stable and unstable) and for the v2 draft, and the typed layer is different in each.

Mission Control needs the opposite shape. It negotiates the version after the socket is open, may have to throw the first socket away and negotiate again on a fresh one, holds a connection for hours, and issues requests from many unrelated places (list, open, prompt, set config) for as long as the socket lives. It also wants to read every payload defensively as untrusted JSON and keep unknown fields, rather than have a typed layer reject or drop them.

## Decision

Take only the SDK's WebSocket stream (`@agentclientprotocol/sdk/experimental/ws-client`, used in `transport/ws-transport.ts`) and write the JSON-RPC peer ourselves (`transport/rpc-peer.ts`, about 200 lines): request/response correlation, optional per-request timeouts, request and notification handlers, `$/cancel_request`, and failing every outstanding request when the socket closes. No other part of the SDK is imported at runtime, and the app does not import the SDK's v1 or v2 typed layers or their types; `transport/wire.ts` declares the few JSON-RPC types it needs, shaped to match the SDK's `AnyMessage`.

The version split is then handled once, by our adapters (`protocol/v1.ts`, `protocol/v2.ts`), which see plain JSON.

## Alternatives considered

- **Use the SDK's `client().connectWith(...)`.** Its callback scope fits a script that runs one workflow, not a long-lived connection used from many places. It would also tie the app to whichever of the SDK's v1 or v2 typed layers we picked, while the whole point of the negotiation step is to not know the version up front. A callback-scoped API could be wrapped into a retained handle, but the wrapper would be about the size of the peer it replaces.
- **Use the SDK's typed layer only for types.** Type-only imports of both entry points would cost nothing at runtime, but they describe a strict wire format. The adapters deliberately accept anything and preserve what they do not recognise, so a strict type would be a promise nothing checks.
- **Write the WebSocket transport too.** This would remove the dependency, but the SDK's stream already handles framing and close for a browser `WebSocket`. The dependency is a single import path, and the `Transport` interface is the seam to replace it behind if it ever becomes a problem.
