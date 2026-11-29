# core/acp/model

The vocabulary the rest of the app speaks about an agent: capabilities, content blocks, tool calls, plans, config options, the session events adapters emit, and the requests an agent makes of the user. It is types, plus a few pure helpers for entity keys. `types.ts` is the whole directory.

It imports nothing from the SDK either, so no wire type leaks upward. It is shaped like ACP v2 whichever version the agent speaks; `docs/decisions/v2-shaped-model.md` says why.

## Reading the types

- **Open on purpose.** Unions such as content blocks, tool kinds, tool statuses and config option types always include a catch-all (`| string`, or an `UnknownBlock`). Values the adapters do not recognise are kept, with the raw wire object where one is useful, and rendered generically. Code that switches over these types must have a default branch.
- **Patch semantics.** A `*Patch` or an optional field on an event means omitted = unchanged, `null` = cleared, a value = replaced.
- **Wire shapes are not the model's shapes.** Where v1 and v2 differ, the model is v2-like, and `protocol/` is where the translation happens. A few types (`FileChange`, `ConfigOption.viaMode`) still show their origin and say so.
- **Entity types and event types are separate.** `SessionEvent` is what arrives; `MessageEntity`, `ToolCallEntity` and the other `*Entity` types are what `core/state` builds out of the events, and they live here so `ui/` and `features/` can name them. Entity keys (`type:id`, see `entityKey` and `messageKey`) stay stable across replays; that is what lets a view keep its place when a session is replayed.
