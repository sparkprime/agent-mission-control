# The session URL is the session's full address

## Context

ACP resumes a session by session id *and* working directory: no method
resolves an id alone, and a session's `cwd` is learnable only from
`session/list`. What addresses a session, then, is the pair — so the URL of
a session, which must carry everything needed to restore the screen, is the
pair: `/c/:connectionId/d/:cwd/s/:sessionId`. The working directory sits in
the path, percent-encoded, as part of the identity, not in a query
parameter as a hint.

Two facts make the encoded segment safe. The router's serialisation encodes
a segment's `/`s and its parser splits only on literal `/`s, so one segment
stays one segment in both directions; and the Pages deployment serves deep
links through its `404.html` fallback without redirecting, so the encoded
form survives a reload or a new tab intact.

## Decision

- Every route below a connection carries the working directory as a
  `d/:cwd` path segment: session, new-session, and the project browse pane.
- The segment is mandatory. Nothing looks a session's `cwd` up: opening a
  session goes straight from the URL to the one resume, and a URL whose
  session the agent no longer knows shows the open-error pane.
- One session has one URL. Links are built from `session/list` rows, which
  carry each session's own `cwd` — a subagent child nested under a project
  links with the directory *it* runs in, not the project's.

The price is inherent to the design: the working directory — a local
filesystem path — appears in browser history, bookmarks and any link a user
copies. That is what addressing a session costs; the alternative was to pay
it in round trips and ambiguity instead.

## Alternatives considered

- **An optional `?cwd=` hint, with a list-scan fallback for links without
  one.** The same session then has several addresses — bare, hinted,
  mis-hinted — and a cold open that arrives without the hint pages the
  agent's `session/list` to recover a fact the URL could have carried,
  with a repair form ("type a working directory") for when the scan fails.
  Two sources of truth for one address, and a fallback path that exists only
  to heal URLs that were never complete.
- **A bare-id route the server resolves.** ACP offers no method to resolve
  an id to its session; a client cannot address a session by id alone, so a
  URL that tried would not be the session's address, only a search key.
- **A point-lookup method (`session/get`), with bare-id routes on top of
  it.** Not in the ACP baseline; agents that need it ship private
  extensions. If the protocol grows one, the `d/:cwd` segment remains the
  identity and the lookup a way to canonicalise a pasted link — revisit
  then.
