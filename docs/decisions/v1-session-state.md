# How a v1 session's state is guessed

## Context

ACP v1 has no notification for whether a session is busy. The one thing a v1
client can verify is its own `session/prompt` request: while it is in flight
the session is working, and its response is the end of the turn. The response
goes to the connection that sent the prompt and to nobody else, so a session
that was already working when this client attached — a second tab, a reload, a
reconnect — is invisible except for what streams in live. The replayed
transcript cannot stand in: v1 marks neither message nor turn boundaries, so a
finished turn and a quietly running one leave identical history.

ACP v2 answers all of this with `state_update` and a resume snapshot, and the
UI takes those as truth. Everything below exists only for v1, and it is a
chain of guesses of decreasing certainty. This file is the one place that
lists them, so the failure modes can be read together.

## Decision

The UI's model has one activity state (`idle`, `running`, `requires_action`,
`unknown`; `ActivityState` in `core/acp/model/types.ts`). For v1 it comes
from these sources, strongest first.

### Reported by this client's own requests

Synthesised by the adapter (`prompt` and `handlePermission` in
`core/acp/protocol/v1.ts`), and only for a turn that adapter started:

- `running` from the prompt request until its response.
- `requires_action` while a permission it was asked is pending, back to
  `running` once answered. An elicitation changes nothing: the card itself is
  the signal.
- `idle` with the response's stop reason when the response arrives, with
  `background: []` — a v1 turn is request-scoped, so nothing of it can still be
  running (see `docs/decisions/unreported-ends.md`). An agent-side error also
  reports `idle`: it never started a turn.
- `unknown`, with no background list, when the request dies with the socket:
  the turn may outlive it and v1 cannot ask.

These are reported states. They never decay and they end with an `idle`, so
Stop on one shows "Stopping…" until the response arrives.

### Inferred from live work evidence

`ConnectionRuntime` (`applyActivityEvent` in `core/state/connection-runtime.ts`)
handles every session that is not the adapter's own turn:

- **Evidence** is content that only a working agent emits: messages, thoughts,
  tool calls and their content, terminals, plans, compactions (`isWorkEvidence`).
  Metadata never counts — usage and title updates arrive exactly when a turn
  ends, and reading them as work would show a spinner when the work stopped.
- Evidence upgrades a session with no record, or `unknown`, to an inferred
  `running`. A reported state is left alone.
- **Decay.** Silence demotes inferred `running` to `unknown` after 5 minutes,
  15 while the newest observed tool call was still non-terminal, since a tool
  can run quietly for a long time. The check runs on a timer and again on any
  non-evidence update. Inference never reaches `idle`: nothing observed says
  the work ended, and `idle` unlocks the send.
- **Replay bracket.** While a session loads, replayed activity and evidence
  are the past and are ignored; what arrives after the replay's boundary
  describes now.
- **Socket drop.** `running` and `requires_action` become `unknown`; `idle` and
  its stop reason stay.
- **Stop.** The turn's end goes only to the prompt's requester, so waiting for
  an `idle` would never finish. Stop on an inferred `running` sends
  `session/cancel` and demotes to `unknown` at once
  (`releaseInferredRunning`); for 5 seconds the cancelled agent's closing
  updates are not evidence, so they do not infer it back.

### What the UI does with each state

- `unknown` does not block the send, and Stop hides until a refused prompt suggests work: an agent that never
  reports, such as any v1 session mid-attach, must not block it forever. A
  prompt sent into work the client cannot see is answered by the agent —
  queued or refused — which is recoverable in a way a permanently blocked
  send is not.
- A prompt the agent refuses while the state is `unknown` or `idle` is
  evidence the agent is busy with work this tab cannot see: v1 takes no prompt
  during work, so the refusal is the agent's own report. The composer's button
  turns to Stop (`SessionStore.suspectedBusy`), the refused words return to
  the input, and the session menu's "Cancel current turn" is always there for
  the same purpose. The cancel's outcome is unobservable, so its "Stopping…" is
  bounded at a few seconds; the next send shows whether it took, and a second
  refusal offers Stop again.
- Inferred `running` blocks the send: v1 accepts no prompt during work, so
  the composer says why while the input keeps taking the next message as a
  draft, sent the moment the guess ends — the decay window, or a Stop whose
  `session/cancel` ends it. The rail marks the row from the same record.
- A subagent child reads its activity from its association, never from this
  inference; with no report it is "Activity unknown".
- Whether a call is still running is a separate belief, marked rather than
  spun (`docs/decisions/unreported-ends.md`).

### Known failure modes

- **Attached mid-turn, no evidence yet.** The session reads `idle` and the
  composer is enabled; a prompt may meet a busy agent. Nothing separates this
  from a finished session.
- **A turn that ends quietly in a tab that did not start it.** The end is never
  seen, so the session stays inferred `running`, the send blocked and the
  input buffering a draft, until the decay window passes or the user presses
  Stop.
- **Quiet but working.** A turn silent past the window reads `unknown` while it
  is still working.
- **Stop's outcome is unobservable** for work this tab did not start. The UI
  cannot say whether the agent honoured the cancel.

## Alternatives considered

- **Infer from the replayed transcript.** A finished turn and a quietly
  running one leave identical history, so every rule is a guess that fails
  visibly in both directions: a spinner that never stops, or a working session
  reading `idle` with a Send button that double-prompts a busy agent.
- **A transcript-diff heartbeat** (load twice, compare). A positive answer
  costs polling round trips and still cannot answer "not running"; the live
  stream answers the positive half for free.
- **Treat `unknown` as working.** Blocks the send forever against agents
  that never report; the transcript heuristic's failure mode, again.
- **Wait for `idle` after Stop on inferred work.** Never arrives; the button
  stays Stop and the send stays blocked until the decay window.
- **A protocol extension method.** Legal, but no v1 agent implements one, and
  v2 already carries `state_update` plus the resume snapshot.
  `docs/decisions/navigation-never-closes.md` collects the detach-shaped ideas
  for an RFD.
- **A shorter decay window.** Fixes the quiet-end lock and makes every
  long-quiet tool read `unknown`.
