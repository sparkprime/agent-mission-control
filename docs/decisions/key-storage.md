# Where the ticket key lives

## Context

A server with a ticket exchange (`docs/decisions/ticket-exchange.md`; [acp-demux](https://github.com/sparkprime/acp-demux) is one) can require a typed credential: a Basic password (the server's own shared key) or a static token presented as Bearer. A browser cannot put an `Authorization` header on a WebSocket, so either travels by a `POST` to the ticket endpoint, which `fetch` can make (`core/acp/transport/ticket-transport.ts`), and the connection needs it again on every reconnect — reload, wake, backoff — which this app does often by design.

Two places can hold it between page loads:

- the shared document (`localStorage`): readable by every tab of the origin and every script on the page, so a stored key is exposed to any XSS in the app — the same exposure the connection URLs already have, but a key is the one field that exists _only_ to be a secret;
- `sessionStorage`: per tab and per origin, survives a reload of the tab, gone with a new tab or browser session.

## Decision

The connections dialog's **remember** checkbox decides, and `ConnectionService.saveConnection` is the one writer. Each authentication section words its own checkbox (_Remember the password in this browser_ for Basic, _Remember the key in this browser_ for the shared Bearer key); it is the same consent either way.

- **checked** — the key goes into the shared document (`PersistedConnection.key`): shared across tabs, kept across browser sessions. It is consent given once, for this connection, and revocable by the same checkbox.
- **unchecked (the default)** — the key goes into this tab's `sessionStorage` only (`session-keys.ts`): a reload of the tab reconnects without asking, a new tab asks again.

Either way the key lives in exactly one place (`ConnectionService.saveConnection`, `ConnectionService.effectiveAuth`). The Basic username is not a secret and always lives in the shared document.

## Alternatives considered

- **Always the shared document, no checkbox.** One fewer field, but a long-lived secret in shared storage is exactly the thing a user should get to decline, and the decline costs little: the failure states its meaning, and the dialog re-asks. Rejected.
- **Never store the key.** Every reload would lose every keyed connection until the user retyped each key — and this app's own reconnect story ("the agent, not the socket, holds the state") makes reloads routine. Rejected.
- **Encrypt it at rest in the shared document.** The wrapping key would be as reachable as the secret it wraps: obfuscation, not protection, and a second thing to get wrong. Rejected.
- **The browser password manager (form autofill).** `sessionStorage` with an explicit checkbox says where the key is and what shares it; an autofill contract with a bare `type=password` input says neither. Rejected.
