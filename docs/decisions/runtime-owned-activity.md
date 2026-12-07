# A session's activity is the connection's, not the view's

## Context

ACP v2 reports a session's foreground state (`state_update`); v1 reports
nothing. The one source of truth every agent can corroborate is the client's
own `session/prompt` request: in v1 the response ends the turn, so while the
request is in flight the session is verifiably working, and when it settles
the stop reason is the turn's verdict.

Activity that lives only in the open session's model cannot answer questions
about sessions no view is showing, and a model is rebuilt from a default on
every open (`core/state/README.md`): the rail cannot mark a session that keeps
working while another one is open, and a reopened model starts from `idle`
whatever the truth. The protocol offers no way to ask an agent "is this
session busy?" in v1, and the replayed transcript cannot stand in — v1 marks
neither message nor turn boundaries, so a finished turn and a quietly running
one leave identical history. A re-attached client can only watch what arrives
live.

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
arrives ("the response alone does not imply `idle`").

Sessions v1 leaves unknowable — already running when the client attached: a
reload, a second tab, a reconnect — are inferred rather than reported. Live
work evidence (content updates: messages, thoughts, tool calls, plans,
compactions — never metadata, since usage and title updates arrive exactly
when a turn ends) upgrades the session to inferred `running`; silence past a
window demotes it to `unknown`, with a longer window while the newest observed
tool call was still live, since a tool can run quietly for a long time.
Inferred states never become `idle`: nothing observed says the work ended,
and `idle` unlocks the composer. When the socket drops, the observable goes
with it: working and waiting sessions become `unknown`, and a v1 prompt that
dies with the socket reports `unknown` rather than an invented stop reason.

`unknown` does not block the composer (`SessionStore.prompt`, the composer's
`running`): an agent that never reports — any v1 session mid-attach — must not
disable it forever, and a prompt sent into work the client cannot see is
answered by the agent, queued or refused, which is recoverable in a way a
permanently disabled composer is not. The Stop button, which needs work the
client can observe, hides with it.

## Alternatives considered

- **Activity in the open model only.** Every session the rail does not show
  is a blank, and every open starts from a default.
- **Infer from the replayed transcript.** A finished turn and a quietly
  running one leave identical history, so every rule is a guess that fails
  visibly in both directions: a spinner that never stops, or a working
  session reading `idle` with a Send button that double-prompts a busy agent.
- **A transcript-diff heartbeat** (load twice, compare). A positive answer
  costs polling round trips and still cannot answer "not running"; the live
  stream answers the positive half for free.
- **Treat `unknown` as working.** Blocks the composer forever against agents
  that never report; the transcript heuristic's failure mode, again.
- **A protocol extension method.** Legal, but no v1 agent implements one, and
  v2 already carries `state_update` plus the resume snapshot, which the record
  simply accepts. `docs/decisions/navigation-never-closes.md` collects the
  detach-shaped ideas for an RFD.
