# Persisted drafts

## Context

A session is created before its first message is typed — the explicit New
session action — so the composer's unsent text has a real session id. But
only the tab's memory had it: a reload, a crash or a closed tab lost a long
message in progress, and ACP has nowhere to put it, because the agent's
record of a session begins at the first `session/prompt`. The leave guard
warned, and saying yes to it orphaned the draft under the session the leave
then deleted: the message was lost either way.

## Decision

**The draft text is the browser's own stored state.** It lives in the shared
document (`PersistedDoc.drafts`, per connection and session), written
through `ConnectionService` on every keystroke like the other shared
caches: it survives a reload, and every tab of this browser sees the same
words. Two tabs typing in one session disagree in write order; last write
wins, which is the whole merge policy a draft needs. Nothing the agent can
re-provide is at stake — the agent never had these words.

**A session holding a draft is not empty.** `SessionStore.release` deletes
a never-prompted session on leave per the `deleteEmptySessions` preference,
and a session this browser holds unsent text or queued images for is
excluded: the session is the draft's place to come back to. The row that
stays in the rail — untitled, until the message is sent and the agent names
the session — is the visible reminder that the draft is there. Clearing the
composer and leaving deletes the session as before.

**Leaving asks nothing.** Navigating within the app loses no draft content
any more — the text is in the shared document and the images are keyed by a
session that stays — so the leave guard was removed rather than reworded.
The one draft content an unload still loses is the queued images, and the
browser's own `beforeunload` ask is the honest warning for them.

**Cleanup is certain-death only.** A draft is cleared when its message is
sent, when the session is deleted from the rail (the delete says so), when
an open answers `session not found` — the agent deleted it — and when the
connection is removed, with its other caches. No sweep drops drafts whose
sessions vanish from `session/list`: an agent that lists only messaged
sessions would make a live draft's session indistinguishable from a deleted
one, and a stored draft no row points at is harmless.

**Images stay in the tab's memory.** Base64 images in the shared document
would eat the storage quota, and a cross-tab image queue is worth less than
the quota. The queue is per session (`core/state/drafts.ts`), so it
survives navigation within the tab and dies with the reload the
`beforeunload` ask warns about.

## Alternatives considered

- **Store drafts in the agent, or extend ACP to.** Nothing in the protocol
  carries unsent input, and a draft-holding session id is all a client can
  key it by; a protocol home for drafts is an RFD, not this browser's to
  wait for.
- **`sessionStorage`.** Keeps a reload but not a closed tab, and a draft
  is this browser's state rather than this tab's; the shared document
  already has the merge rules and the cross-tab following.
- **A per-project pending slot with a client-minted id** (compose before
  creating a session). Reimplements server identity on the client to spare
  one empty session, loses the config bar and slash commands — they exist
  only once `session/new` has answered — and is needless while the eager
  create already gives every draft a real session id.
- **Sweeping drafts against `session/list`.** Covers the deleted-on-the-
  agent case a not-found open already covers, and deletes live drafts
  against agents that list only messaged sessions.
- **Keep the leave guard with new wording.** A confirm that protects
  nothing is a question the user has to answer for no reason; removed.
