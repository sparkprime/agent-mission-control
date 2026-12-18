# core/persistence

The browser-side state that survives a reload, in two documents:

- `PersistenceStore` (`local-storage.ts`) — the **shared** document, in `localStorage`: connections, display preferences, the subagent cache, the usage cache and the recent-models list (the model options the user last picked per connection — a choice rather than a reported fact, stored because a new session's default is the one thing no agent can re-provide). Every tab of this origin reads and writes the same document, so every change is applied to freshly-read storage (`mutate`) and a `storage` listener pulls in another tab's writes. Its header is the contract.
- `TabStore` (`tab-store.ts`) — **this tab's** document, in `sessionStorage`: rail expansion, rail visibility and width, and per-block expansion. One writer, nothing to merge.
- `session-keys.ts` — **this tab's** acp-demux keys: the ones the dialog saved without the *remember* consent of their section. Kept apart from the shared document for exactly as long as that consent is absent; `ConnectionService` is the writer, and `docs/decisions/key-storage.md` is the why.

Everything else the UI shows is re-provided by the agent, so this directory is deliberately small. The two caches are the exceptions: subagent parentage and usage reports that some agents only ever send live, never in a replay, so a reload that cannot ask for them keeps the last one this browser saw. Adding a field to either document is a decision about the strategy in the root README, not a convenience.

`ConnectionService` writes connections and the caches — including the model picks `SessionStore` records on a confirmed pick — and reconciles its runtimes with the shared document as it changes. The settings screen writes display preferences. The rail and the transcript's entities write the tab document. Other code only reads; `SessionStore` reaches the usage cache and the recent models through `ConnectionService`.