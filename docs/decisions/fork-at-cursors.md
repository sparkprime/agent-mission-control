# Cursors are kept, not shown; forking acts at them

## Context

An unstable v2 RFD adds _session cursors_: positions in a conversation that a
method can act at, announced by the agent as `cursor_update` session updates
with an opaque `cursorId`, an anchor to an entity the client holds, and
capabilities saying which methods accept the position. Codex's ACP adapter
announces them on every session — a fork cursor before each prompt and one at
each turn's end — so a client that does not know the update renders a stream
of "unrecognized update" chips.

The RFD pairs cursors with `session/fork`, which copies a session's history
into a new one, optionally at a cursor. Without cursors, a client cannot know
which positions an agent will accept, and can only fork whole sessions.

## Decision

`cursor_update` is translated in the v2 adapter into a `cursor` event and kept
in the model as a map keyed by `cursorId` — the upsert the RFD defines: the
first anchor wins and is never replaced, `capabilities` patch (omitted keeps,
`null` clears, an object replaces). Cursors are position metadata, not
timeline entities: nothing renders for them, which is what removes the
unrecognized-update noise, and the transcript indexes them by the entity their
anchor names to offer actions on that row.

A cursor the client cannot place — no anchor, an unknown anchor type or
position, or an anchor to an entity it does not hold — offers no action. The
RFD forbids guessing a position, and a replay is what rebuilds cursors, so an
anchor that resolves after the next replay is not lost either.

Two actions cover what cursors are announced for today, both offered only
where a cursor advertises `fork` and the agent advertises `session.fork`:

- **Fork from here**, on any entity a cursor sits after: `session/fork` with
  that `cursorId`, then the new session's route, which replays the copy.
- **Edit message**, on a user message a cursor sits before: fork there and
  seed the copy's draft with the message's text. The fork omits the message;
  the draft is the browser's own (`docs/decisions/persisted-drafts.md`), so
  seeding it is a local write, and the composer opens ready for the
  replacement.

The session menu also offers **Fork session** with no cursor at all — a
capability-only action, available on v1 as well, where the agent chooses the
fork point (the latest history it can copy, per the method's spec).

v1 does not opt into cursors (`clientCapabilities.session.cursors` is not
sent), so a compliant v1 agent never announces them and the v1 adapter has no
`cursor_update` case; one that does anyway is kept and shown generically, as
any unknown update is. `session/fork` itself is version-neutral and both
adapters implement it.

## What else we considered

- **Filtering `cursor_update` out.** Smallest change, but it throws away
  exactly the data the fork feature needs, and the unrecognized-update chips
  were the symptom of a missing feature, not of a too-honest UI.
- **Showing cursors as transcript chips.** A cursor is a position, not an
  event: it has no time, its anchor may resolve late, and the actions it
  enables live on the anchored row, not on a row of their own.
- **`session/rewind`** (also cursor-driven) needs a client capability
  declaration in `initialize` and a destructive method this UI has no design
  for yet; it stays unbuilt until asked for.
