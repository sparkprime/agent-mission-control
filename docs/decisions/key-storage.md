# Where the acp-demux key lives

## Context

An [acp-demux](https://github.com/sparkprime/acp-demux) server can require a shared key (`--key-file` / `ACP_DEMUX_KEY`). A browser cannot put an `Authorization` header on a WebSocket, so the key travels by a `POST /ticket` fetch that can (`core/acp/transport/acp-demux-transport.ts`), and the connection needs the key again on every reconnect — reload, wake, backoff — which this app does often by design.

Two places can hold it between page loads:

- the shared document (`localStorage`): readable by every tab of the origin and every script on the page, so a stored key is exposed to any XSS in the app — the same exposure the connection URLs already have, but a key is the one field that exists *only* to be a secret;
- `sessionStorage`: per tab and per origin, survives a reload of the tab, gone with a new tab or browser session.

## Decision

The connections dialog's **remember the password** checkbox decides, and `ConnectionService.saveConnection` is the one writer. (The dialog says *password* because that is the pair users know; the server's own docs say *key* — `--key-file` / `ACP_DEMUX_KEY` — and the two words name the same secret.)

- **checked** — the key goes into the shared document (`PersistedConnection.key`): shared across tabs, kept across browser sessions. It is consent given once, for this connection, and revocable by the same checkbox.
- **unchecked (the default)** — the key goes into this tab's `sessionStorage` only (`session-keys.ts`). A reload of the tab reconnects without asking; a new tab or browser session starts without the key, and its connection fails the ticket exchange until the key is re-entered in the dialog. The server does not mind: a reconnect is a fresh ticket either way.

Either way the key lives in exactly one place: saving with the consent moves it out of the session store, saving without it moves it back, and clearing the field clears both. The username is not a secret and always lives in the shared document; `effectiveCredentials` is where the two stores meet a connect.

## Alternatives considered

- **Always the shared document, no checkbox.** One fewer field, but a long-lived secret in shared storage is exactly the thing a user should get to decline, and the decline costs little: the failure states its meaning, and the dialog re-asks. Rejected.
- **Never store the key.** Every reload would lose every keyed connection until the user retyped each key — and this app's own reconnect story ("the agent, not the socket, holds the state") makes reloads routine. Rejected.
- **Encrypt it at rest in the shared document.** The wrapping key would be as reachable as the secret it wraps: obfuscation, not protection, and a second thing to get wrong. Rejected.
- **The browser password manager (form autofill).** `sessionStorage` with an explicit checkbox says where the key is and what shares it; an autofill contract with a bare `type=password` input says neither. Rejected.