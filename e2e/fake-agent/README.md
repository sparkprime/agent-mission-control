# fake-agent

An ACP agent that runs in-process inside the Playwright worker, on a real WebSocket server on port 0; the app connects to `ws://127.0.0.1:<port>/<profile>` and the URL path picks the profile. Tests control it with plain method calls on `FakeAgentServer` (`agent` in the fixtures).

The socket is real because the socket lifecycle is where a class of app behaviour lives: dropped sockets, reconnect backoff, and the second socket `core/acp/protocol/negotiate.ts` opens when an agent answers a v2 `initialize` with version 1. Each needs a socket to drop, a backoff to wait out or a second socket to open, which a transport pair joined in memory inside the page cannot offer.

```
server.ts       http + ws upgrade on port 0; the URL path picks the profile; the control API
ws-transport.ts a ws socket as raw text frames
wire.ts         per socket: raw-frame log, fault and cap application, in-flight tracking
brain/          the protocol behaviour itself; see its README
```

The split is deliberate: `brain/` knows ACP and nothing about sockets, tests or faults; the wire and server know sockets and faults and nothing about ACP beyond JSON-RPC framing, `initialize` and `session/prompt`. The brain talks to the app through the app's own `RpcPeer` over a `Wire`, which is the one thing it shares with the app, so a framing or id-correlation bug in `RpcPeer` could be mirrored on both sides and cancel out. Every frame is therefore also parsed independently with `JSON.parse` and logged as the wire saw it, where such a bug shows. It is mitigated, not excluded: `RpcPeer` is not independently checked.

## Profiles

All profiles serve the same seeded session set, so one spec can run against several with identical user-visible assertions.

| Profile      | Wire shape                                                | Exercises              |
| ------------ | --------------------------------------------------------- | ---------------------- |
| `v2`         | protocol 2, message ids, `resume` with `replayFrom`       | the modern path        |
| `v1`         | protocol 1, `session/load`, no message ids, modes         | the v1 adapter         |
| `v1-minimal` | v1 without `loadSession`, `resume` or prompt capabilities | capability degradation |
| `no-list`    | v2 with no `session/list`                                 | rejection at connect   |

A `v1` profile answers protocol 1 even to a v2-shaped `initialize`, which is how the app's v1 fallback (a second socket) is reached. The other negotiation branches (an error, an unknown version, a hang) are faults on the first socket of a profile, not more profiles.

State lives per profile in its brain and survives across sockets within a test, as in a server that keeps running: a reload re-attaches and gets a full replay. `reset()` runs before every test and wipes brains (sessions are re-seeded with new random ids), capability patches, faults, the log, violations and `allow` declarations, and closes every socket.

## Tickets

`agent.tickets` models a ticket-exchange server's browser authentication, under [acp-demux](https://github.com/sparkprime/acp-demux)'s names unless `rename()` says otherwise: a keyed connection `POST`s the key as HTTP Basic to `/<profile>/ticket` (`require(key)` turns the endpoint on) and presents the issued single-use, 15-second ticket as the `acp-ticket.<value>` subprotocol, which the upgrade echoes — without the echo a browser fails the handshake, and `silentUpgrade()` makes exactly that case (a backend that does not speak the exchange). `rename({ endpoint, field, subprotocol })` serves the same exchange under other names — the endpoint's path under the profile's, the dotted path of the ticket in the JSON answer, the subprotocol prefix, either of which may be empty — for the specs of a connection that configures them. `bearer(token)` is the other credential the endpoint accepts — a static shared key or a minted token, the way a real server's authenticator validates a bearer token — and `bearerMinted()` accepts whatever this server's minter has served (for the JWT shape, whose every mint answers a fresh token). A wrong key is 401, `refuseOrigin()` is 403, and a plain upgrade against a ticketed server is refused. The username is ignored, as the real server's default is. `issued()` and `redeemed()` count the exchange, and prove the app fetches one ticket per socket and never reuses one. `attempts()` counts the `POST`s, refused ones included, and proves a refused key is stated as an error rather than retried.

## The token minter

`agent.tokens` models the corp-style endpoint a token-endpoint connection mints from: `serve(tokens, { expiresIn, shape })` turns on `/<profile>/token` (`agent.tokenUrl(profile)` hands the URL a seeded connection wants), which answers a signed-in-looking request with a token — served in order, the last repeating — as standard OAuth JSON, as a nested shape the connection's advanced paths must read (`shape: 'nested'`: `{data: {accessToken, ttl}}`), as a JWT whose expiry lives in its own claims and nowhere else (`shape: 'jwt'`, `expiresIn` seconds ahead), as a token that states no lifetime at all (`shape: 'bare'`), or with no token at all (`shape: 'tokenless'`, the malformed answer). `refuse()` answers 401, the browser-not-signed-in case. The first mint sets a session cookie and every later mint demands it back — a fetch without the browser's credentials is answered as refused — so the re-minting specs prove the app's request carries `credentials: 'include'`, the one thing the real sign-in cannot work without. `issued()` counts the mints, refused ones included.

## Faults

Applied to inbound requests in `wire.ts`, per method:

| Fault          | The handler | The app sees                                        |
| -------------- | ----------- | --------------------------------------------------- |
| `delay`        | runs        | the answer after `ms`                               |
| `hang`         | does not    | no answer, ever                                     |
| `error`        | does not    | the given RPC error                                 |
| `respond`      | does not    | the given canned result                             |
| `dropResponse` | runs        | no answer: the side effect happened, the reply lost |

`hang`, `error` and `respond` short-circuit before the brain, so the request has no side effects. `dropResponse` is for the other case: a session that exists but whose `session/new` never returned.

A fault is sticky until `reset()` or its `once` scope, and applies to all sockets of all profiles unless the `Scope` narrows it to a profile or to the `'first'`/`'second'` socket of a profile. `{ socket: 'first' }` with `respond('initialize', ...)` is how the negotiation branches are reached. `dropSockets` closes every live socket now, or the socket on which a given method next arrives (once). `refuseConnections` makes the server refuse upgrades, the "agent is down" case, while test control keeps working.

`push` sends a `session/update` to every socket that opened the session, and `request` sends an agent-initiated request (permission, elicitation) on the socket that opened it. They cover whatever the brain's keyword-driven turns do not. `usageLiveOnly` flags a session to stop recording its usage reports into history — a harness that reports usage live but never replays it, for the browser-side usage cache. `addSessions` seeds more listed sessions into a profile's brain — rows without turns — so a spec can size a project's listing.

## Log, caps and in-flight tracking

`log.entries()` is every raw frame in and out. `log.count(method, since)` counts frames from the app with that method, optionally since a `log.mark()`; tests use it for "exactly one `session/new`" assertions, guarded by `settled()` in `fixtures.ts`.

A per-method call cap, counted per profile across its sockets, backs those assertions. The default is 25, raised per method with `allow.rpcCap`. A request arriving after more than the cap is answered with an error, so a runaway loop ends instead of eating memory, and an `rpc-cap` violation fails the test at teardown with the method and count.

The wire also tracks the requests in flight on each socket, in both directions. `settled()` reads that, and the `duplicate-request` oracle is decided from it.

## Expected socket closes

The `socket-close` oracle fails a test when the app closes a socket and the test did not expect it. A close is expected when it follows one of:

- a test drop (`dropSockets`) or `reset()`;
- the first socket of a v1 negotiation retry, which the app disposes (`SocketState.negotiationStale`);
- a request the test hung with a fault, which the app can only escape by closing;
- `allow.socketClose()`, for specs that reload, navigate away, or disable or delete a connection in the UI, and for an agent rejected at connect.

Anything else, such as the app dropping its own socket or reconnect churn, violates.
