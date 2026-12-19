# Shared and per-tab persistence

## Context

The app is a static page that talks to agents over a WebSocket, and its README promises several sessions at once as several browser tabs. Two tabs of one origin share `localStorage`, and a persisted document that is read once at boot and written whole on every change gives every tab a private stale copy: a tab that adds a connection is silently overwritten by a tab that merely collapses a rail row, and a deletion resurrects the next time the other tab saves. The agent — the source of truth for everything that matters — is never at risk, but the rail and the subagent cache are written by ordinary use, so the clobber is not a rare corner: any two working tabs eventually eat a connection.

## Decision

Two documents, with different owners and different problems. `src/app/core/persistence/` holds both.

**The shared document** (`local-storage.ts`, `localStorage`): connections, display preferences, the subagent cache, the usage cache (the last usage report per session, with its arrival time), the recent-models list (the model options the user last picked per connection — a stored choice rather than reported fact; see `recent-models.md`) and the unsent draft text per session (words the agent never received; see `persisted-drafts.md`). One per origin; every tab reads and writes it.

- Every change is a `mutate`: a function applied to freshly-read storage, in one synchronous read → apply → write. A tab therefore never writes from a stale base — it merges into whatever the other tabs committed — and two tabs cannot tear the write, because each `mutate` runs as one uninterruptible task.
- A `storage` listener re-reads the document when another tab writes it, so a tab that only reads follows along without a reload.
- `ConnectionService` reconciles its runtimes with every document change: a connection that appeared gets a runtime, a removed one is disposed, a changed config is applied. The subagent cache another tab learned is folded into this tab's registry as unconfirmed `extension` associations — never as a live announcement, which this tab never saw.
- The one conflict a user can hit: editing a connection that another tab removed since the dialog read it. The save reports it, the dialog says so and stays open; nothing is silently written.

**The tab document** (`tab-store.ts`, `sessionStorage`): rail expansion, rail visibility and width, per-block expansion (thoughts, tool calls). Per tab because it is a tab's view of the app, not the app's state — two tabs reading the same agent want different rows open. `sessionStorage` keeps it across a reload of this tab, duplicates it with the tab, and starts a fresh tab from the defaults.

Preferences stay in the shared document: they are defaults the user sets once (the settings screen is their only writer) and expects everywhere. Per-block expansion seeds from them, so a fresh tab starts at the preference and a long-lived tab drifts from it — on purpose: the tab remembers what its reader opened, even after the preference changes.

## Alternatives considered

- **One document and a `storage` listener.** Synchronises the rail between tabs, which is exactly the behaviour per-tab state exists to avoid: collapsing a row here would collapse it in a window reading a different session. Rejected for that reason.
- **Compare-and-swap with a revision, retried on conflict.** Catches the stale-base write but makes every ordinary change (a rail click, a cache refresh) a potential conflict, and the retry needs a merge policy anyway. The per-write re-read is the same cost with no conflicts to resolve.
- **`navigator.locks` around the write.** The read → apply → write is already uninterruptible, so a lock guards nothing; it would only make writes async. Rejected.
- **`BroadcastChannel` or a `SharedWorker`.** More machinery than a `storage` event to reach the same one origin, and a channel still needs the same merge on the receive side. Rejected.
- **Seeding a fresh tab's rail from the last state another tab wrote.** A new tab would inherit another tab's rows open, and the seed would need the shared document's merge machinery to stay honest. The reset is the simpler contract: a fresh tab starts collapsed.
- **Per-block expansion in the shared document.** Same cross-tab interference as the rail, and keys that only make sense per session. Rejected with the rail.
- **The usage cache in the tab document.** Usage is an agent-reported fact every reader of a session shows identically, not a tab's view of the app, and a fresh tab benefits from the last report this browser saw just as a refreshed one does. The tab document stays view state only. The one hazard of sharing — a report that went stale while this browser was not watching — is answered by the report's arrival time, which the UI shows next to it.
