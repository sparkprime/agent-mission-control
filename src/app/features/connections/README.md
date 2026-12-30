# connections

The manager for connection configs (name, URL, optional host alias override, enabled, order), which are the only agent-related thing the browser stores. Each card displays its effective host alias — the trimmed override when set, otherwise the WebSocket URL's hostname. It is the Connections section of the Settings page (`ConnectionManager`), listing the configs with live status and offering add, edit, enable/disable, reorder and remove.

The rail's connection menu Edit… deep-links here with the connection's id as the URL fragment; the manager opens that connection's edit dialog, scrolls to the section, and consumes the fragment so the URL shows what the screen shows.

## Statuses

Each card shows a status dot and a label for the `ConnectionRuntime` status: disabled, idle (never opened), connecting, initializing, ready, authentication required, error, reconnecting. The vocabulary is core's; this page and the rail present it.

## Test

Test opens a throwaway connection, runs only `initialize`, shows the result and drops the connection. It is the one place in `features/` that talks to the protocol layer directly instead of going through `core/state`, so the probe never disturbs a runtime that is up: no open session is touched and a connected runtime keeps its socket. A success is evidence the runtime acts on: a Test that reaches the endpoint reconnects a connection sitting in `error`, `auth-required` or a `reconnecting` cycle — the same thing a pressed Reconnect does — so a badge never calls failed an endpoint the probe just reached; the reconnect then lands `ready`, or back in a failed state, by its own connect path. A failed Test changes nothing. A pending row is shown while it runs, and an in-flight test is never rendered as a failure.

The result is a capability matrix. It is the app's primary diagnostic when a new harness misbehaves: it shows exactly what the agent advertised, which is what everything else in the UI is gated on. Because it comes from `initialize` alone, it cannot show anything only learnt from a session (such as which config options the agent offers). An agent that doesn't advertise `session/list` is unusable, since the rail cannot discover its projects. `negotiate` rejects it, so Test shows a failure with that message instead of a matrix, exactly as a real connection would.

## Authentication

There is no login flow. If connecting fails with an authentication error from an agent that advertises auth methods, the connection shows the "authentication required" status and the rail points here, but this page can only show the advertised methods: a labelled "Advertised authentication methods" list at the bottom of a Test result, one row per method with its type — the spec allows several. The list is information only — the agent authenticates itself; methods that need a terminal, such as opencode's `auth login`, run on the agent's host.

### Backend types

The dialog's Backend select decides how the URL is reached:

- **Simple WebSocket** — the default: a plain socket, no subprotocol. Covers every `websocketd`-style backend; the dialog's websocketd recipes show only for it.
- **Ticketed WebSocket** — a server that can demand a credential at a ticket endpoint and takes the resulting one-time ticket as a WebSocket subprotocol. It reveals the Authentication select and the _open the server's page_ link. Tickets are not standard ACP, so the type is explicit rather than guessed: against a standard backend the ticketed handshake fails. The names of the exchange are settings, not assumptions about a product (`docs/decisions/ticket-exchange.md`); a new connection starts with [acp-demux](https://github.com/sparkprime/acp-demux)'s.

### Ticket authentication

The Authentication select picks the credential a connection presents. A browser cannot put a header on a WebSocket, so whichever is chosen travels by `fetch` — which can send any header — to the ticket endpoint, exchanged there for a one-time ticket the socket presents as a subprotocol. The ticket URL is derived from the connection URL, so with a server that uses acp-demux's names there is nothing to change.

The **Advanced** section, there once a credential is chosen, holds the exchange's names: the **ticket endpoint** (a path added to the connection URL's, a whole `http(s)` URL, or empty for the connection's own path), the **ticket JSON path** (required) and the **subprotocol prefix** (empty offers the bare ticket). They start as acp-demux's `/ticket`, `ticket` and `acp-ticket.`, in the fields and editable, and are stored as they stand whatever the authentication. A token endpoint's own paths (below) share the same section. Save waits for a usable endpoint, a JSON path and a prefix made of subprotocol characters.

- **None** — a plain socket, no exchange. A server that wants a credential refuses it at the handshake.
- **HTTP Basic** — the username and password fields. The dialog's "password" is the server's shared key: the word users know for the pair. Both fields are optional, and a connection without a password opens the plain socket of None, whatever the backend type.
- **Shared key (Bearer)** — one field: the key, sent whole as the Bearer credential. For an authenticator that validates a static token instead of a Basic pair — the same exchange, a differently framed secret.
- **Token endpoint (browser sign-in)** — a URL whose answer carries a bearer token (`docs/decisions/token-endpoint-auth.md`). The browser signs in to it by its own means — Kerberos via the OS, a client certificate, an existing session — and without interaction: a login page cannot be answered inside a `fetch`, so an endpoint that wants one is stated as a failure, not prompted for. The answer's token is read at the OAuth paths by default; the Advanced section holds a token path, a lifetime path and a fallback lifetime for minters that answer in a shape of their own.

The token is held in the tab's memory for the lifetime the answer stated, one entry per endpoint URL shared by every connection that mints from it, and re-minted silently afterwards — so a reload costs one request, not a re-login. A token the ticket endpoint rejects is re-minted once (a rotation this browser may have missed); a second rejection is stated.

The failures of the exchange state their meanings in the error text — unreachable, wrong credentials, refused origin, wrong backend, and the mint's own unreachable, refused and no-token — the meanings come from `core/acp/transport/ticket-transport.ts`.

The password and key fields have an eye button that shows their text; every opening of the dialog, and every change of authentication, starts them hidden.

A typed secret — the Basic password, the shared key — is gated by its section's _remember_ checkbox: the consent that stores it in the shared document; without it, it lives in this tab's session storage and a new tab asks for it again (`docs/decisions/key-storage.md`). A minted token is a secret too, and is never stored at all: the endpoint re-mints it silently, so there is nothing to remember (`core/acp/transport/token-endpoint.ts`).

For `wss://` URLs the dialog links to the server's own page, and the rail's error pane offers the same link when an exchange failed the way an untrusted certificate fails. Nothing detects a self-signed certificate — a failed `fetch` to a `wss://` server is indistinguishable from an unreachable one — so the link, which opens the page a certificate has to be accepted on, is a remedy to try, not a diagnosis.

Browsers cannot send custom headers on a WebSocket, so on the standard type a credential can only travel in the URL, which is stored as typed. The connection dialog warns when a plain `ws://` URL points at a non-loopback host, because traffic and any token in the URL are then unencrypted. The browser's own rules apply and are not worked around: a page served over `https://` can only open `wss://` URLs, and a `wss://` endpoint with a self-signed certificate must first be accepted once in the browser (see Backend types for how the app offers that).

The first-run explanation and security note live on the landing page (`features/landing`).
