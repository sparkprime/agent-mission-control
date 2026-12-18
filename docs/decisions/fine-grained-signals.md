# Replay buffers and a hand-kept key set for the session model

How `SessionModel` is built (one signal per entity, a `timeline` of keys) is in the header of `src/app/core/state/session.model.ts` and `src/app/core/state/README.md`. This record covers the two parts of it that look redundant.

## Context

Opening an existing session replays its whole history as a burst of events, and a transcript can hold thousands of entities. Two operations are asked of every one of those events: apply it to one entity, and decide whether it creates a new entity at all. If the second is answered by scanning the timeline, a replay costs entities times events, which is enough to freeze the tab. If each replayed event writes a signal, the transcript can render once per event.

## Decision

Replay and live events take two different paths through `SessionModel.apply`.

- **Replay is buffered.** While the phase is `replaying`, `apply` writes to plain maps and arrays and creates no signals. `publishReplay` creates the signals and writes `timeline` once, so a long history costs one render. A reconnect or reopen builds a new `SessionModel` rather than patching the old one, which is what lets replay use private buffers.
- **Live events write one signal each.** After publication, an event writes the one signal of the entity it touches.
- **`timelineKeys` is a `Set` kept by hand beside `timeline`.** Deciding whether an event creates an entity is O(1) however long the session is. `timeline` is a signal holding an array, so it cannot answer membership cheaply, and the code that adds, removes or renames a key updates both. The replay buffer has its own set (`replayTimelineKeys`) for the same reason.

## Alternatives considered

- **Applying replayed events through the live path.** It reuses the code but writes a signal, and potentially renders, per event, so a long session is slow to open.
- **Checking membership by scanning the key array.** It is the obvious implementation, but it costs entities times events on every replay.
- **A single signal holding the entity list, with immutable updates.** It is the simplest model, but every chunk would produce a new list and re-render the whole transcript.

The cost of the first render after publishing is `docs/decisions/transcript-not-virtualized.md`.
