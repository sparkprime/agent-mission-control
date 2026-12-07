# Timing is measured by the client

## Context

ACP carries no timestamps. The one time anywhere in the protocol is a session's
`updatedAt` — "last activity", on `session/list` and `session_info_update` —
and nothing per message, per tool call, per turn or per terminal exists in v1
or in the v2 draft. Every object has a `_meta` escape hatch, but the spec is
explicit that a client must not assume anything about it, so an agent *may*
stuff a start time there and no client can depend on it.

So every duration this UI shows is measured here, from when things arrive:
`firstSeen` when an entity is first observed live, `lastSeen` on every live
update, `endedAt` when a final status (or a terminal's exit) is observed
live. Replay carries none of it — history has no clock, and a replayed entity
has `live: false` and no durations — which also keeps replayed and live
entities honest about which they are.

## Decision

A running entity shows its elapsed since it was first observed here, ticking
once a second while it runs and freezing into the final duration
(`endedAt − firstSeen`) when the end arrives. Both derive from one shared
clock (`ui/live-clock.ts`): a single module-level signal written by a single
`setInterval`, read inside `computed`s, so however many rows are ticking
there is one timer, and zoneless change detection renders only the rows whose
text actually changed. No component keeps its own timer.

The elapsed is labelled by what it is: observed here. Attaching mid-run
starts the count at the attach, not at the agent's own start — the client
cannot know that — and a reopened session shows no elapsed for its replayed
history at all, for the same reason it shows no durations.

## Alternatives considered

- **Per-row timers.** N running rows, N intervals, N places to leak a timer;
  the strip, the row and the terminal card would each tick independently.
- **Relative time from `updatedAt`.** One timestamp per session says nothing
  about a single tool call, and a stale one misleads: "5m ago" reads as the
  call's age.
- **Ask the agent through `_meta`.** No agent promises anything there, and
  the spec forbids relying on it; a client-only measure works on day one with
  every harness.
- **No elapsed at all.** A spinner answers "is it running" but not "how
  long", which is the first question anyone asks of a long build.