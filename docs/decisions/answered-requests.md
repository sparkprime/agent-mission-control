# Answered questions are recorded in the transcript

## Context

An agent asks its user a question through a request (`elicitation/create`, the shape
opencode's `question` tool sends): the form renders in the transcript, the agent
blocks, and the answer is the request's response. Nothing the agent replays carries
that answer — a past request is complete, and its response is not part of any
`session/update` — so the history a reopened session shows has the agent's side of
every question and none of the user's answers.

A permission request is the same mechanism in a different shape: the answer is a
pick of one of two buttons, allow or reject, and the tool call it concerns reports
its own completion or cancellation in the timeline.

## Decision

**Answering a question leaves a record in the timeline** where the form stood, so
the agent's reply follows it (`answer.ts` has what it shows). A URL-mode question's
"Done" answers cancel without anything answered in-app, and records nothing.

**A permission answer records nothing.** A pick between allow and reject is a
boolean, and the tool call it authorises already reports itself in the timeline.

**The record lives only in the tab's memory.** It is an `answer:<request id>`
entity that `SessionModel.insertAnswer` adds to the open model, and it goes when
the model does: a reload, a reconnect, or leaving the session and opening it again
builds a fresh model from what the agent replays, which is everything except the
answers this tab gave. The agent was told each answer when it was given, and its
own next message usually reflects it, so a reopened history loses the form's
wording, not the decision.

This differs from unsent drafts (`docs/decisions/persisted-drafts.md`), which are
persisted. A draft is words only the browser holds: the agent has never received
them, so losing them loses them for good. An answer is words the agent already
holds; a stored copy would only be a second, unconfirmable account of the
conversation next to the agent's own.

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
