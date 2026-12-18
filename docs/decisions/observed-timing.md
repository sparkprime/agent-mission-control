# Timing is measured by the client

## Context

ACP carries no timestamps. The one time anywhere in the protocol is a session's
`updatedAt` — "last activity", on `session/list` and `session_info_update` —
and nothing per message, per tool call, per turn or per terminal exists in v1
or in the v2 draft. Every object has a `_meta` escape hatch, but the spec is
explicit that a client must not assume anything about it, so an agent *may*
stuff a start time there and no client can depend on it.

## Decision

Every duration this UI shows is measured here, from when things arrive:
`firstSeen` when an entity is first observed live, `lastSeen` on every live
update, `endedAt` when a final status (or a terminal's exit) is observed
live. A running entity shows its elapsed since `firstSeen`, and the final
duration is `endedAt − firstSeen`.

Two consequences follow, both deliberate:

- Replay carries no timing. History has no clock, so a replayed or reopened
  session's entities have `live: false` and show no durations.
- Attaching mid-run starts the count at the attach, not at the agent's own
  start, which the client cannot know. The elapsed is labelled as observed
  here.

## Alternatives considered

- **Relative time from `updatedAt`.** One timestamp per session says nothing
  about a single tool call, and a stale one misleads: "5m ago" reads as the
  call's age.
- **Ask the agent through `_meta`.** No agent promises anything there, and
  the spec forbids relying on it; a client-only measure works with every
  harness.
