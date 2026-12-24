# Persisted drafts

## Context

A session is created before its first message is typed — the explicit New
session action — so the composer's unsent text has a real session id. ACP
has nowhere to put that text: the agent's record of a session begins at the
first `session/prompt`. If the browser does not keep it, a reload, a crash
or a closed tab loses a long message in progress.

## Decision

**The draft text is the browser's own stored state, despite "the agent is
the source of truth".** Nothing the agent can re-provide is at stake — it
never had these words — so they live in the shared document beside the other
browser-kept state, and survive a reload (`core/state/drafts.ts`).

**A session holding a draft is not empty.** `SessionStore.release` does not
delete a never-prompted session that this browser holds unsent text or
queued images for: the session is the draft's place to come back to, and the
untitled row that stays in the rail is the visible reminder that the draft
is there. Clearing the composer and leaving deletes the session per the
`deleteEmptySessions` preference — when the tab created it; leave-cleanup
is scoped to the tab's own creations, so a draft on a session the tab did
not create keeps that session too (`docs/decisions/navigation-never-closes.md`).

**Leaving asks nothing.** Navigating within the app loses no draft content:
the text is stored and the images are keyed by a session that stays. The one
content an unload loses is the queued images, and the browser's own
`beforeunload` ask is the honest warning for them.

**No sweep of drafts for vanished sessions.** A draft is cleared only when
its session is known gone: sent, deleted from the rail or the session's own
header, answered `session not found` on open, or its connection removed.
Dropping drafts whose sessions are missing from `session/list` would delete
live drafts against agents that list only messaged sessions, where a
draft-holding session is indistinguishable from a deleted one. A stored draft
no row points at is harmless.

**Images stay in the tab's memory.** Base64 images in the shared document
would eat the storage quota, and a cross-tab image queue is worth less than
the quota.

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
- **A confirm on leave.** Navigation within the app loses no draft content,
  so the confirm protects nothing and asks the user a question for no
  reason.
