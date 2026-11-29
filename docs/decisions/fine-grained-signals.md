# Fine-grained signals for the session model

## Context

A session streams: a reply arrives as hundreds of small chunks, and opening an existing session replays its whole history as a burst of events. A transcript can hold thousands of entities. If each event invalidated the transcript, streaming would re-render everything per token, and opening a long session would render per replayed event.

Two operations have to stay cheap no matter how long a session grows: applying one event to one entity, and deciding whether an event creates a new entity at all. The second is asked of every event — thousands of times over one replay — and if the answer is found by scanning the timeline, the work of a replay is proportional to entities times events. On a long session that is enough to freeze the tab.

## Decision

`SessionModel` (`src/app/core/state/session.model.ts`) is split into pieces that change independently:

- Each entity (message, tool call, terminal, compaction, subagent card) lives in its own signal, held in a map by entity key.
- `timeline` is a signal of the ordered list of keys only. It is written when an entity is created, never when one is updated. The transcript renders `@for` over keys, and each entity component reads its own signal, so a chunk re-renders one component.
- `apply` computes the event's key, runs the matching reducer on that one entity and writes that one signal. Session-wide state (config, activity, usage) is one more signal, and plans have their own.
- A `Set` of keys mirrors `timeline`, so deciding whether an event creates a new entity is O(1) however long the session has grown.
- During replay, `apply` writes to plain maps and arrays and creates no signals. When the load completes, the model is published in one step: signals are created once and `timeline` is written once. A long history costs one render.

A reconnect or reopen creates a new `SessionModel` rather than patching the old one, which is what lets replay work on private buffers.

Known limit: publishing still renders the whole transcript in a single pass, so a very large session makes that one pass heavy. Virtualising the transcript is the eventual answer, and nothing in the model prevents it.

## Alternatives considered

A single signal holding the entity list, with immutable updates, is the simplest model. Every chunk would produce a new list and re-render the whole transcript. Rejected for that reason.

Applying replayed events through the live path would reuse the code but produce one signal write, and potentially one render, per event, so a long session would be slow to open. Rejected in favour of buffering.

Checking membership by scanning the key array is the obvious implementation, but it is the entities-times-events cost above, paid on every event. The model keeps its own `Set` mirror so `apply` never pays it.
