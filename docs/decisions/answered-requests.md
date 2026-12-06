# Answered questions are recorded in the transcript

## Context

An agent asks its user a question through a request (`elicitation/create`, the shape
opencode's `question` tool sends): the form renders in the transcript, the agent
blocks, and the answer is the request's response. Nothing the agent replays carries
that answer — a past request is complete, and its response is not part of any
`session/update` — so the history a reopened session shows has the agent's side of
every question and none of the user's answers. A reader catching up meets an agent
that asks and is never told, and the one who answered sees their own answer vanish
the moment they give it.

A permission request is the same mechanism in a different shape: the answer is a
pick of one of two buttons, allow or reject, and the tool call it concerns reports
its own completion or cancellation in the timeline.

## Decision

Answering a question leaves a green record in the timeline, inserted where the form
stood when it was answered, so the agent's reply follows it. The record shows the
headline the question was asked under, and each question next to the chosen answer,
worded as the form worded them — never the options, which are the form's, not the
record's.

- A chosen option shows its label; a typed answer shows verbatim what was typed; a
  boolean shows Yes/No. Decline and Cancel record as one line of their own, because
  the agent is told those too. A URL-mode question's "Done" answers cancel without
  anything answered in-app, and records nothing.
- The record is green because the answer is the user's own words — the message
  band's colours — and the transcript wraps it in `.entity.prompt`: previous / next
  (`Alt+↑` / `Alt+↓`) step onto it as onto one of the user's messages.
- A permission answer records nothing: a pick between allow and reject is a
  boolean, and the tool call it authorises already reports itself in the timeline.

The record is the client's own state, an `answer:<request id>` entity the model
inserts (`SessionModel.insertAnswer`). It dies with the model: a reload or a reopen
replays what the agent has, which is everything except the answers this tab gave —
the same bargain as unsent drafts, and consistent with the agent being the source of
truth. The agent's own next message usually reflects the answer anyway, so history
loses the form's wording, not the decision.

## Alternatives considered

- **Record permission answers too.** One shape for every answered request, but a
  boolean pick says nothing the tool call's status does not, and "Allow" next to a
  question that offered two words of choice is noise wearing the colour of
  substance.
- **Persist the records in the shared document.** The answer would survive a
  reload, but the browser would own a growing slice of conversation the agent cannot
  confirm — against the agent being the source of truth — and a record could
  outlive or contradict the session it answered.
- **Render the agent's own record instead.** An agent that routes its questions
  through a tool call may carry the answers in the call's raw output, but that
  renders as JSON behind a collapsible, generic by design, and only when the
  question happened to be a tool call.
