# core/acp/protocol

Speaks ACP over a `RpcPeer` and produces the model. `negotiate.ts` picks the version; `v1.ts` and `v2.ts` are the two adapters, both implementing the `AgentAdapter` contract in `agent.ts` (with `BaseAdapter` for the shared callback plumbing). `subagents.ts` is the wire side of child sessions, shared by both. `wire-helpers.ts` holds the defensive readers every adapter uses.

## How adapters read the wire

- **Payloads are untrusted JSON.** Adapters never assume a field exists or has the right type; they read through `wire-helpers.ts`, fall back to a default, and carry on. An update that cannot be used at all (no id, say) is dropped; one that is merely unfamiliar is kept as an `unknown` event with its raw payload. Nothing here throws on the shape of a message.
- **Presence means change.** A patch contains a field only if the field was on the wire (`'title' in update`), because the model distinguishes omitted (unchanged) from `null` (cleared).
- **Replay is a stream.** Opening a session with replay sends its history through `onEvent` as ordinary events, followed by `replayComplete`. Everything before it is history; everything after is live.
- **Agent requests wait for a person.** Permission and elicitation requests are delivered with a `respond` callback and answered whenever it is called; nothing times them out. A request too malformed to show is answered as cancelled.
- **Timeouts.** Short requests time out (`negotiate` after 15 s, session operations after 30 s). `session/prompt` and a replaying open do not, since either can take hours.

## v1 against v2

The model is v2-shaped. This is how v1 differs, and so what `v1.ts` has to rebuild; `v2.ts` passes the v2 column through.

|                                       | v1                                                                                     | v2 (and the model)                                       |
| ------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Message identity                      | chunks usually carry no `messageId`                                                    | every message has an id                                  |
| Tool calls                            | `tool_call`, then `tool_call_update`s                                                  | `tool_call_update` is an upsert                          |
| Plan                                  | `plan`: one plan, replaced whole, no id (`plan_update` with ids if the client opts in) | plans have ids and can be removed                        |
| Diffs                                 | before/after text                                                                      | structured operations and a git patch                    |
| Modes                                 | `modes` and `session/set_mode`, apart from config options                              | config options with a `mode` category                    |
| Config options                        | `id`, `group`                                                                          | `configId`, `groupId`                                    |
| End of replay                         | the `session/load` response                                                            | a `replay_complete` update                               |
| End of turn                           | the `session/prompt` response                                                          | `state_update`; the response only acknowledges           |
| Foreground state                      | not reported                                                                           | `state_update` (idle, running, requires action)          |
| Prompts during a turn                 | not allowed                                                                            | inserted or held                                         |
| Cancel a single tool call or terminal | not possible                                                                           | `tool_call/cancel`, `terminal/cancel`                    |
| Client capabilities                   | filesystem, terminal, and opt-in flags for later additions                             | elicitation only; the additions are part of the protocol |
| Session fork                          | `sessionCapabilities.fork`                                                             | `capabilities.session.fork` (same method, same params)   |
| Session cursors                       | not opted in; a compliant v1 agent never announces them                                | `cursor_update`, upserts the model's cursor map          |

History is replayed by `session/load` in v1 but by `session/resume` in v2, and v1's own `session/resume` replays nothing. `SessionApi` therefore has `openWithReplay` and `resumeWithoutReplay`, and the capabilities say which an agent supports.
