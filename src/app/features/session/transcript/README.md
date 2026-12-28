# session/transcript

The scrolling timeline of a session. `transcript.ts` decides what appears, in what order and how scrolling behaves; `entities/` holds one component per kind of thing that can appear. Every tool call is its own row — runs of consecutive calls are not grouped (`docs/decisions/tool-calls-not-grouped.md`). A question the agent asks renders inline while it waits; answered, it is replaced by its green record (`entities/answer.ts`), a prompt landmark like the user's own messages (`docs/decisions/answered-requests.md`).

The timeline is the model's ordered list of entity keys (`type:id`). An entity keeps the position of its first update; later updates change it in place, including re-opening a finished tool call. Streaming therefore touches one entity's signal and re-renders one component, not the transcript.

- Each entity renders inside a `.entity` wrapper carrying its `data-key`. The key is how scroll position survives a replay, and the wrapper is where `content-visibility: auto` skips off-screen work (`docs/decisions/transcript-not-virtualized.md`). Entity components know nothing about scrolling.
- Expanded or collapsed state starts from a preference where there is one (`collapseThinking`, `collapseToolCalls`) and, for thoughts and tool calls, from what this tab last chose (`tab-store.ts`). Nothing crosses to the shared document or another tab.
- An entity a fork cursor names carries hover actions (`entities/fork-actions.ts`): fork from just after it, and — on the user's own message — edit it by forking just before it. The cursor itself renders nothing; it is position metadata the model keeps.
- Nothing is dropped for being unrecognised. Unknown entity kinds, content blocks, tool kinds and statuses are shown generically.
