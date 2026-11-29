# Normalise both ACP versions to a v2-shaped model, at the edge

## Context

Agents in the wild speak ACP v1. ACP v2 is a draft ("Preview") that changes the wire format in ways that matter to a UI: messages and plans have ids, `tool_call_update` is an upsert, a replay ends with an explicit `replay_complete`, a `state_update` reports whether the agent is running, idle or waiting, and patches have defined omitted/`null`/value semantics. v1 has none of these, so a v1 client has to guess where messages begin and end, cannot tell that a session is busy, and has to treat some updates as whole replacements.

The UI needs to render both, and to keep working when v2 changes before it settles.

## Decision

Define one internal model shaped like v2 (`core/acp/model/types.ts`): entities upserted by type and id, patch semantics throughout, an explicit replay boundary, an activity state. Both adapters produce it. The v2 adapter is close to the identity function. The v1 adapter does the real work and reconstructs what v1 left out: it synthesises message ids, a plan id, the replay boundary and the activity state, and folds v1's separate `modes` into config options. Everything above `core/acp` sees only the model and never learns which version was negotiated.

v2's wire details are confined to `protocol/v2.ts` and the negotiation step, so a change in the draft is a change to one adapter.

## Alternatives considered

- **Model v1 and map v2 down to it.** Simpler adapters on the v1 side, but v2's ids, upserts and activity state would be thrown away to match v1's lossy shapes. The UI would be stuck with v1's weaknesses even against agents that fix them.
- **One model, with version checks in the UI.** Cheap to start, then every component and reducer needs to know about both protocols, and each new difference leaks upward. This is what a single normalisation point is meant to prevent.
- **Support v1 only until v2 is stable.** Avoids the draft's churn, but v1 cannot show a session that is already running when the tab attaches, and the design would have been shaped around v1's gaps.
- **Support v2 only.** Not workable while the agents people run speak v1.
