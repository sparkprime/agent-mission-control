# connections

The manager for connection configs (name, URL, enabled, order), which are the only agent-related thing the browser stores. The page lists them with live status and offers add, edit, enable/disable, reorder and remove.

## Statuses

Each card shows a status dot and a label for the `ConnectionRuntime` status: disabled, idle (never opened), connecting, initializing, ready, authentication required, error, reconnecting. The vocabulary is core's; this page, the rail and the browse pane only present it.

## Test

Test opens a throwaway connection, runs only `initialize`, shows the result and drops the connection. It is the one place in `features/` that talks to the protocol layer directly instead of going through `core/state`, so a Test never touches the real runtime: it neither disturbs an open session nor reflects the runtime's own status. A pending row is shown while it runs, and an in-flight test is never rendered as a failure.

The result is a capability matrix. It is the app's primary diagnostic when a new harness misbehaves: it shows exactly what the agent advertised, which is what everything else in the UI is gated on. Because it comes from `initialize` alone, it cannot show anything only learnt from a session (such as which config options the agent offers). An agent that doesn't advertise `session/list` is unusable, since the rail cannot discover its projects. `negotiate` rejects it, so Test shows a failure with that message instead of a matrix, exactly as a real connection would.

## Authentication

There is no login flow. If connecting fails with an authentication error from an agent that advertises auth methods, the connection shows the "authentication required" status and the rail and browse pane point here, but this page can only show the advertised methods (as chips in a Test result). Methods that need a terminal, such as opencode's `auth login`, have to be run on the agent's host.

Browsers cannot send custom headers on a WebSocket, so a credential can only travel in the URL, which is stored as typed. The connection dialog warns when a plain `ws://` URL points at a non-loopback host, because traffic and any token in the URL are then unencrypted. The browser's own rules apply and are not worked around: a page served over `https://` can only open `wss://` URLs, and a `wss://` endpoint with a self-signed certificate must first be trusted once in the browser.

The first-run explanation and security note live on the landing page (`features/landing`).
