# core/state

Everything the UI knows about connections and sessions. It sits on the protocol layer's `AgentAdapter`: a negotiated connection that exposes a `SessionApi`, a capability set and a normalised, version-independent `SessionEvent` stream. The adapter handles the wire format. Features reach an agent only through this state layer.

## What lives where

```
ConnectionService  (connection.service.ts) one ConnectionRuntime per configured connection; writes persisted connections and rail state
ConnectionRuntime  (connection-runtime.ts) one connection: socket, status, capabilities, session list, subagent associations
SessionStore       the one session this tab shows, and every action on it: prompt, cancel, config, rename, fork, permission answers
SessionModel       that session's transcript and state, as signals; fed by the reducers
drafts             the unsent composer content per session: text in the shared document, images in the tab's memory
project-index      derives projects from a session list
host-groups        groups connections by effective host alias and folds their projects per host
project-folders    the folder tree over projects (per connection or merged per host) for the rail
```

State is held in signals, and components read them. They change it only through the methods of these classes.

- Projects and sessions are the agent's. `ConnectionRuntime` keeps the session list it was given; `project-index.ts` groups it. Nothing about either is persisted.
- A `ConnectionRuntime` is shared by the rail (listing) and the session view. Connections open on demand: at load (auto-connect preference, on by default), when a rail row is expanded, or when a session is opened. A load-time connect that fails terminally opens the row it failed on: a fresh tab starts with every row collapsed, and the row's pane is where the failure is stated.
- A tab holds exactly one session. Opening another releases the current one and discards its model; there is no in-tab cache of sessions, and a released session keeps running on the agent. Releasing never stops a session: per ACP, `session/close` stops its work, so nothing navigational sends it. A never-prompted session that holds a draft (`drafts.ts`) is not deleted on leave — the session is the draft's place to come back to — and neither is one whose open did not complete: an empty model is then the failure's artifact, not the agent's report. A request the agent makes while no view shows a session is held by the connection, and re-attaches when a view opens the session again. Reopening replays what happened.

## Opening a session and reconnecting

`SessionStore.open` does the following. The `cwd` ACP needs to load a session comes from the route: it is part of the session's address, a `d/:cwd` path segment.

1. Release the session already open.
2. Create a fresh `SessionModel` in phase `replaying` and subscribe it to its connection.
3. Load the session with replay. Replayed events are applied to plain objects, not signals.
4. When the load completes, publish the model in one step and move to phase `ready`. A long history costs one render, not one per event (`docs/decisions/fine-grained-signals.md`).
5. Later events apply live, one signal each.

On the first open after a v2 `session/new`, the view can use the creation response and live updates captured on the same connection. This handoff avoids a replay before the first prompt. If the connection or the complete handoff is no longer available, opening uses replay. A first open without replay is not evidence for empty-session cleanup.

When the socket drops, the runtime moves to `reconnecting` and the open session to `disconnected`. The rail keeps its session list during retry backoff; it drops the list on terminal failure or disable. Automatic recovery does not need another full listing. The last complete transcript stays mounted while the replacement model buffers replay, and sending stays disabled until that model is ready. The last handshake — version and capabilities — is remembered through the outage, so nothing the agent offered — image attachments among them — is withdrawn by a mere disconnect: a disconnect is a status, not a teardown. A successful replay publishes the replacement in one step. Entity keys let the view keep its rows and scroll position. A failed replay leaves the last complete transcript visible; a truncated replay is discarded and retried on the next connection. Through all of it the session itself is untouchable: `release` deletes on leave only a session whose emptiness is attested (`cleanup`) — a pending or failed open, or a resume without history, says nothing about what the agent holds.

A lost prompt response does not establish whether the prompt arrived or the turn stopped. If a prompt has no acknowledgement or matching user message in replay, its local copy remains with a delivery-unconfirmed label. The client never resends it automatically. Agent requests survive a view release, but their old RPCs cannot be answered after socket loss; only requests delivered on the new connection are actionable.

## Optimistic state

There are two cases, both reconciled when the agent answers: the user message just sent, and a config option when the response omits the new list. Everything else shows only what the agent has reported. A failed rename, for example, changes nothing.

## Session activity

`ConnectionRuntime` keeps the last known foreground activity per session — v2 `state_update` reports, v1's synthesised prompt and permission reports, and inferences from live work evidence where v1 leaves a session unknowable (`SessionActivity` in `connection-runtime.ts`). The rail reads it for sessions no view shows, and `SessionStore.open` seeds a new model from it, so a session that was working when this tab navigated away reopens as working, and one that ended while away carries its stop reason. A replay bracket keeps the history a load replays out of the record; a v2 agent's post-replay snapshot is where the truth arrives. Inferred `running` decays to `unknown` when the evidence goes quiet, and a socket drop turns every working session `unknown`. `unknown` never blocks the composer. The connection owns the record because a view's model is rebuilt on every open and cannot answer for a session no view shows. The v1 inference rules and their failure modes are `docs/decisions/v1-session-state.md`.

## Subagents

An agent can mark a session as a child of another. `subagent-registry.ts` holds what the connection knows about that, the project index nests children under parents, and `SessionStore` makes them read-only. The registry header has the model and its caveats.
