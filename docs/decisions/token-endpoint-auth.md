# Tokens from a browser-sign-in endpoint

## Context

An acp-demux server can demand a credential at its ticket exchange, and its
authenticator is injectable: whatever validates a header fits. HTTP Basic
with the server's own shared key is one option; a corporate deployment
usually has another — an endpoint that answers a browser-authenticated
request (Kerberos via the OS, a client certificate, an existing session)
with a bearer token the server's authenticator then validates. The browser
does the signing in: `fetch` with `credentials: 'include'` lets it present
its credentials invisibly, where the app could never type them. The one
thing the app can add is knowing where to ask and what to read.

## Decision

Beside the typed credentials — a Basic pair, or a shared key presented whole
as the Bearer credential — the acp-demux connection has a third way to
authenticate: a **token endpoint**. The connection stores the endpoint's URL and how
to read its answer — the OAuth paths by default, with overrides in the
dialog's Advanced section for a minter that answers in a shape of its own
(`core/acp/transport/token-endpoint.ts`). Neither the URL nor the paths are
secrets, so they live in the shared document like the connection URL.

- **Non-interactive by requirement.** Sign-in has to work without
  interaction: a redirect to a login page inside a `fetch` cannot be
  answered, so an endpoint that wants one fails as a refusal or a malformed
  answer, and the connect states that. There is no prompting and no popup —
  an interactive OAuth flow is a different feature, with a dialog of its own.
- **One token per endpoint URL, in the tab's memory.** The minted token is a
  secret and is never stored in either persisted document: the endpoint
  re-mints silently, so losing it — a reload, a new tab — costs one request.
  Connections that share an endpoint share the entry; a mint in flight is
  joined rather than repeated.
- **Held for the stated lifetime, minus a margin.** The lifetime is read
  from the answer (`expires_in` or the configured path), else from the
  token's own JWT `exp`, else the configured fallback. A tenth of it,
  clamped to 5 s … 5 min, is held back, so a 12-hour token survives a night
  of reconnects without re-minting per socket while a short-lived one is
  never held stale.
- **One re-mint on rejection.** A token the ticket endpoint refuses may be
  stale — minted before a rotation this browser missed — so the exchange
  drops the entry, mints again, and asks once more. A second refusal is the
  token the endpoint stands behind: `wrong-credentials`, terminal, the same
  as a wrong key.

The server side is untouched: the minted token arrives as a `Bearer` header
at the same `POST /ticket`, so the server's authenticator validates it the
way it validates anything else.

## Alternatives considered

- **Browser credentials on the ticket exchange itself.** `credentials:
  'include'` straight at the server's own endpoint, no token, where the
  server does Negotiate: the smaller surface, but it needs the server (or a
  proxy in front of it) to speak the corporate sign-in, and it has no
  answer for a token the server wants presented as a header elsewhere. Not
  built; the token endpoint covers the deployment that has a minter.
- **Storing the minted token.** It would survive a reload without a request,
  but it is a secret in a shared document — the exact thing the
  *remember the password* consent exists to gate — and it saves only a
  silent request the browser makes anyway. Rejected.
- **Refreshing on a timer.** A timer would mint tokens nobody needs and
  race the sockets that do; the mint is demand-driven, at connect, which is
  the only moment the token is used. Rejected.
- **An authentication plugin.** A deployer-supplied JS module could run any
  flow, interactive included, but it drags in a plugin loader, a versioned
  contract and a deployment story for what the declarative config covers
  whenever the minter answers standard JSON. Deferred until a real minter
  needs it.
- **Interactive OAuth (popup, authorization code).** A different flow with
  a client id, a redirect URI and a refresh token; it cannot share this
  dialog's fields or this transport's fetch. A separate feature if it is
  ever asked for.