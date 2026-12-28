# features/session

The main pane when a session is open: what the agent has said and done, and the controls to talk to it. `SessionPage` is the routed component; it hands the open session's model to four children:

```
header/      where you are, the title, whether the session is busy
transcript/  the timeline, and requests from the agent answered inline
work-strip/  the strip of running work under the transcript, derived from the timeline
plan-panel/  the agent's plan, just above the composer
composer/    the input, attachments, send / stop, and the config bar
```

`NewSessionPage` is the transient `/c/:connectionId/d/:cwd/new` route: it creates a session and redirects to its route. `attention.ts`, tracked from `SessionPage`, owns the tab-strip signs: the favicon, a live status badge (green satellite while a turn runs, red when the last one stopped uncleanly, standard otherwise), and the hidden-tab attention flag, which it exposes so `features/shell/title.ts` can prefix the document title and a browser notification can carry it.

Everything here reads one `SessionStore.current` (the session this tab shows) and calls back into the store; no component here owns session state. Which route opens what is `app.routes.ts`; the session's address — connection, working directory, session id — is the route, and `core/state/session.store.ts` opens it.

## Subagent children are read-only

A session that appears in `connection.subagents.associations()` is a subagent child: its parent created and owns it, and this UI only observes it. `core/state/subagent-registry.ts` explains how children are known and trusted. The rules every component in this directory applies to a child:

- No prompting, no config changes (`session/prompt`, `session/set_config_option`, `session/set_mode` are not permitted for a child), no rename, no delete. The composer says why and its config controls render disabled.
- Stop is the one control, and only while the association says the child can `cancel`.
- Activity comes from the association's reported state, never from the child's own model. No report means "Activity unknown", never idle.
- The way back is the header's "Open parent session"; the parent's transcript links in with a subagent card.

`SessionStore` enforces the same rules again, so a component that forgets still cannot send.

## Forking

`session/fork` copies the open session's history into a new one. Three actions, all through `SessionStore.fork`, which returns the new session's id for the caller to navigate to (the store owns no routes):

- The session menu's **Fork session** needs only the capability; with no cursor the agent picks the fork point, and on v1 that is the only fork there is.
- **Fork from here**, a hover action on an entity a cursor sits after (v2 agents announce cursors; the model keeps them and the transcript indexes them by the anchored row). Nothing shows for a cursor itself — it is position metadata, not a transcript entity.
- **Edit message**, a hover action on a user message a cursor sits before. The fork omits the message and its text seeds the copy's draft, so the composer opens ready for the replacement.

A fork is this tab's creation like `session/new` is, so leaving an empty, unprompted copy can clean it up — a replayed copy with history never reads as empty. A refused fork shows in the header's error badge, next to the rename error; the source session stays open either way.

## Stopping

After the user presses Stop the session shows "Stopping…" in both the header pill and the composer until the agent reports idle. For a child, the association's idle report clears it. Work the client only inferred (a v1 turn another tab or connection started) has no end it can observe, so Stop sends the cancel and releases the session to `unknown` at once instead of waiting (`ConnectionRuntime.releaseInferredRunning`, `docs/decisions/v1-session-state.md`). Both components derive this from `SessionStore.stopping`. A cancel sent while no work is visible (the session menu's "Cancel current turn", or Stop offered after the agent refused a prompt as busy, `SessionStore.suspectedBusy`) reports no end either, so there "Stopping…" lasts a few seconds and then the composer is Send again.

## Optimistic state

Almost nothing is shown before the agent confirms it. The exceptions:

- A sent message appears at once as a local user entity (dimmed). When the agent queues it behind a running turn it also carries a "queued" badge. The store reconciles it with the agent's own copy of the message; where the agent never echoes one, the local copy stands.
- A config change shows a pending spinner on the bar while the request is in flight; the displayed value changes only when the agent's answer arrives.

A rename is deliberately not optimistic (see `header/`). A permission answer removes the card at once. An answered question is replaced by its green record in the timeline (`transcript/entities/answer.ts`), which shows the question next to the chosen answer and doubles as a prompt landmark.

## Drafts

The composer's draft text is kept per session in `DraftStore` (`core/state/drafts.ts`), which writes it into the shared document as it is typed: a reload keeps it, and every tab of this browser sees the same words. Queued image attachments stay in the tab's memory — the shared document is no place for base64 images — so unloading with any queued asks before dropping them. Leaving a session asks nothing: the text is stored, the images are keyed by a session that release keeps, because a never-prompted session holding a draft is not deleted on leave. A session deleted — from the rail or from its own header — or one the agent no longer has, takes its draft with it.
