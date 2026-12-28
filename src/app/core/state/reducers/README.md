# core/state/reducers

Pure functions from the previous value and a `SessionEvent` to the next value: no Angular, no DOM, no I/O. `SessionModel` is the only caller. It decides which value an event addresses, calls the matching reducer and stores the result, so the reducers hold the event semantics and the model holds the signals.

Rules shared by every reducer here:

- Input events are already normalised to the v2 shape. No reducer inspects a protocol version.
- `undefined` in means the event creates the entity.
- Patches follow v2 semantics: an omitted field is unchanged, `null` clears or resets it, a value replaces it. Content that streams (`append`, `toolContentChunk`, `terminalOutput`) is appended instead.
- A reducer never mutates its input; it returns a new object, or the same one when nothing changed.
- An event that arrives for an entity before its creating event creates the entity with defaults and applies itself.

`timeline.ts` defines which entity an event addresses (`keyForEvent`), as a key of the form `type:id`. Keys are stable across replays: they are built from ids the agent assigned, or that the adapters synthesise deterministically. An entity therefore keeps its position, and a transcript can be restored by key after a reconnect.

Events with no entity key (config, commands, activity, info, usage) fold into `SessionState` through `session-state.ts`. Plans are replaced wholesale by plan id and handled in `SessionModel`. Cursors upsert into the model's cursor map through `cursor.ts`, which also maps an anchor to the entity key it names — the one place a cursor becomes placeable.
