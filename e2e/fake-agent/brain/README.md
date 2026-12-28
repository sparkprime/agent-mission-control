# brain

The protocol behaviour of the fake agent: what an ACP agent says and does, with no sockets, faults or test control in it (those are `server.ts` and `wire.ts`, one level up). The brain is written by hand to mimic real agents. It knows only what maintainers have taught it, so a spec for a new harness quirk starts here.

- `agent.ts` is the version-independent base class: the keyword-driven turn script, permission and elicitation requests, config options, capability patches. `seed.ts` is the seeded sessions' data and `peers.ts` the per-socket bookkeeping.
- `delegation.ts` extends it with subagent delegation: the children, their announcements, and what a replay sends for them.
- `v1.ts` and `v2.ts` extend that with the two wire shapes. The server builds one brain per profile (`FakeAgentV1`, with a `minimal` flag, for `v1` and `v1-minimal`; `FakeAgentV2` for `v2` and `no-list`).

## How it behaves

- **Seeded sessions.** Every brain starts with fourteen sessions spread over three working directories, newest first, each with a replayable conversation. `session/list` pages by five, so "Show older" is reachable without scripting. Ids are random; titles, directories and prompts are not.
- **Keyword-driven turns.** The prompt text picks the script (`fail`, `abandon`, `elicit`, `subagent`, `delegate`; the rules are on `promptCommon`). `abandon` streams a tool call as running and ends the turn without its final update — a harness that goes quiet — which is what the running-work specs mark. Otherwise a turn thinks, plans, calls tools, asks for permission, streams a reply and reports usage, with real-time delays between steps, so turns look like a real agent's at the cost of a slower suite. Anything the script cannot express goes through the server's `push` and `request`.
- **One peer per socket.** A second socket (the v1 negotiation retry, a reload, another tab) must not take over the first one's notifications. Updates go to every socket that opened the session; agent-initiated requests go to the socket whose `session/prompt` is running.
- **Capability patches.** `CapabilityPatch` removes image or audio prompts, elicitation, config options or `session/set_title` from what the agent advertises and does, so a degraded scenario is a one-line patch, not another profile. A patch applies from the next `initialize`.
- **Randomness and time are real.** Ids and usage numbers are random and timestamps are wall clock, so specs cannot rely on them.

## v1 and v2

| Area              | v1                                                         | v2                                                         |
| ----------------- | ---------------------------------------------------------- | ---------------------------------------------------------- |
| Opening a session | `session/load` replays, then answers; `resume` does not    | `resume` with `replayFrom` replays, then `replay_complete` |
| Messages          | chunks without ids; replay keeps one chunk per message     | message ids; whole messages in replay, chunks live         |
| Activity          | no state notifications: the client infers it from the call | `state_update`                                             |
| Plan              | `plan` entries                                             | `plan_update` with a `planId`                              |
| Tool calls        | `tool_call` then updates; diffs as old and new text        | `tool_call_update` throughout; diffs as git patches        |
| Terminal output   | plain text in the tool call                                | `terminal_update` and base64 `terminal_output_chunk`       |
| Modes             | `modes` and `session/set_mode`                             | a `mode` config option                                     |
| Session cursors   | none — the client never opts in                            | `cursor_update` before each prompt and at each turn's end  |
| Authentication    | none advertised                                            | `authMethods`: an agent method and a terminal one          |
| Slash commands    | none                                                       | `availableCommands` on open                                |

## Imitating real harnesses

Most of the brain follows the protocol. The places where it deliberately imitates a real harness's behaviour, or a realistic agent as opposed to a minimal one, say so where they happen:

- **Streaming boundaries.** Live chunks split mid word, mid code span, mid emphasis and mid table row, like a token stream; replay history consolidates them. A client that renders chunks as separate documents shows it.
- **Titles.** Opening a session restores its title; `session/set_title` normalises what it stores and returns the stored form.
- **Config values are per session.** A value set through `session/set_config_option` (or, on v1, `session/set_mode`) reflects back to that session only. A new session reports the scripted defaults, the way a real agent starts a new session at its configured model rather than at the previous session's pick — which is what makes the client's remembered-model default observable on the wire.
- **Fork and cursors.** Both versions answer `session/fork`: a copy of the source's history, cut at the cursor's anchored entity when a `cursorId` is given, whole otherwise. The v2 brain announces fork cursors the way codex-acp does — one before each user message (the edit position) and one after the turn's last entity, before the idle report and at the end of a replay. Cursor ids are stable per position, so a replay re-announces the same cursor instead of piling up ids.
- **Subagents.** `delegate` turns imitate opencode's child sessions, `subagent` turns a spec-conformant announcing agent. See `runDelegation`.
