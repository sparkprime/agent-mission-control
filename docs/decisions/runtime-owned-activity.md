# A session's activity is the connection's, not the view's

## Context

ACP v2 reports a session's foreground state (`state_update`); v1 reports
nothing, and its guessed substitute is `docs/decisions/v1-session-state.md`.

Activity that lives only in the open session's model cannot answer questions
about sessions no view is showing, and a model is rebuilt from a default on
every open (`core/state/README.md`): the rail cannot mark a session that keeps
working while another one is open, and a reopened model starts from `idle`
whatever the truth.

## Decision

`ConnectionRuntime` owns the last known activity per session, the way it owns
held agent requests: `activity` events are recorded whether or not a view
subscribes, a reopened model is seeded from the record, and the rail reads it
for every session it does not show (`SessionActivity` in
`connection-runtime.ts`). The record is connection memory, never persisted.

Reported states come from v2 `state_update` and from v1's synthesised prompt
and permission reports. During a session's replay bracket the record ignores
the history the replay carries — everything before the boundary is the past —
and accepts what follows it, which is where a v2 agent's resume snapshot
arrives ("the response alone does not imply `idle`"). What the record holds
for a v1 session no report covers is inferred, by the rules in
`docs/decisions/v1-session-state.md`.

## Alternatives considered

- **Activity in the open model only.** Every session the rail does not show
  is a blank, and every open starts from a default.
- **A protocol extension method.** Legal, but no v1 agent implements one, and
  v2 already carries `state_update` plus the resume snapshot, which the record
  simply accepts.
