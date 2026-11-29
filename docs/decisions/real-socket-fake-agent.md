# A real-WebSocket fake agent in the test worker

## Context

A whole class of app bugs lives in the socket lifecycle: dropped sockets, reconnect backoff, and the second socket that `core/acp/protocol/negotiate.ts` opens when an agent answers a v2 `initialize` with version 1. A fake that joins the app and the agent with an in-memory transport pair inside the page cannot express any of that — there is no socket to drop, no backoff to wait out, no second socket to open — so the suite drives the app over a real WebSocket, exactly as it runs in production.

## Decision

The fake agent is a real WebSocket server (`e2e/fake-agent/server.ts`) started inside each Playwright worker on port 0. The app connects to it with an ordinary `ws://127.0.0.1:<port>/<profile>` URL, and the URL path selects the profile. The protocol behaviour (the "brain") lives in `e2e/fake-agent/brain/`.

The server runs in the worker rather than as a separate process because test and agent then share a process: faults, the frame log and pushes are plain typed method calls, with no control channel and no second port. One port per worker, with every profile on it, keeps parallel workers from colliding.

The brain keeps one peer per socket, so a second connection — the v1 negotiation retry, a reload, a second tab — gets its own peer instead of silently taking over every notification and agent-initiated request. Capability patches remove a capability from what the agent advertises and does, so a degraded scenario is a one-line patch rather than a profile of its own.

Reusing the app's `RpcPeer` in the brain is the one thing the fake shares with the app. The server therefore logs every frame from the raw socket text and parses it independently, so a framing or id-correlation bug in `RpcPeer` shows up in the log. This mitigates the shared code but does not remove it.

## Alternatives considered

- **An in-memory transport pair inside the page.** It joins app and agent with no socket in between, so it cannot express drops, backoff or the second-socket retry: the layer where those bugs live stays untested.
- **A fake agent in a separate process.** It would need a control channel (an HTTP server and a second port) for every fault, push and log read, in place of method calls.
- **One port per profile.** More ports to allocate and to hand to specs, with no gain over selecting the profile by URL path.
