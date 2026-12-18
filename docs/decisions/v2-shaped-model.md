# The internal model follows draft v2; v1 is upgraded at the edge

## Context

Agents in the wild speak ACP v1, while ACP v2 is a draft ("Preview") that may still change. v2 carries what a UI needs and v1 lacks: message and plan ids, an explicit end of replay, and a reported activity state. A model has to be shaped after one of them, and the other is translated to it.

## Decision

The model (`core/acp/model/types.ts`) follows v2, the less common and still-moving protocol, and `protocol/v1.ts` upgrades v1 to it: it synthesises message ids, the plan id, the replay boundary and `activity` events, and folds `modes` into config options. The model is not built on stable v1 with v2 mapped down to it.

Nothing in `core/state` branches on the negotiated version. The only read of `adapter.version` there is the `ConnectionRuntime.version` signal, which no logic depends on. Where v1 cannot supply what v2 reports, the state layer infers it from live updates; `docs/decisions/v1-session-state.md` lists those guesses.

## Cost

- v1 carries the cost of the upgrade. Synthesised ids and activity are guesses, and a v1 session already running when the client attaches is not known to be busy until live updates show it.
- The model is not purely v2. `FileChange` holds both v1's before/after text and v2's structured operations, and `ConfigOption.viaMode` marks an option folded in from v1 `modes`, because the two protocols differ in ways that cannot be hidden.
- The model follows a draft. A change to v2 can change the model, not only `protocol/v2.ts`.

## Alternatives considered

- **Model v1 and map v2 down to it.** The v1 adapter stays simple, but v2's ids, upserts and reported activity are discarded to fit v1's shapes. The UI inherits v1's gaps even against agents that fill them.
- **One model, with version checks in the UI.** Cheap to start, but every component and reducer must know both protocols, and each new difference leaks upward. A single upgrade point prevents this.
- **Support v1 only until v2 is stable.** The design would be shaped around v1's gaps, and moving to v2 later would mean reworking the model and everything above it.
- **Support v2 only.** Not workable while the agents people run speak v1.
