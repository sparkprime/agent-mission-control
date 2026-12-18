# Recent models

## Context

A new session starts on the agent's default model, so the model the user
works with must be chosen again for each session. ACP offers no way to send
configuration with `session/new` — only `cwd` is passed, and the create
response arrives with defaults already chosen. The agent cannot supply the
user's last model either: the session list carries no configuration, and at
creation time no session exists yet to ask. The browser must remember it.

## Decision

**What is stored.** The model-category options the user picked, per
connection: a list of `{configId, value}` picks, newest first, deduplicated,
capped at five. Only names of categories (`category: 'model'`) and never of
agents — the app special-cases nothing else, and this is no exception. The
list lives in the shared persistence document
(`PersistedModelPick` in `core/persistence/local-storage.ts`), written only
through `ConnectionService` like the other shared caches, so it survives a
reload and crosses tabs; a removed connection takes its picks with it.

**What updates it.** Only a confirmed pick: `session/set_config_option`
succeeding on a model-category option, with the agent's own answer winning
when it adjusted the value. Opening or resuming a session seeds nothing —
reading an old session is history, not a choice, and would silently flip the
default.

**What consumes it.** New sessions apply the newest pick the agent still
offers (`SessionStore.applyRememberedModels`), and the model picker lists the
picks first (`ConfigBar.recentItems`). Both doc comments carry the details.

## Alternatives considered

- **Per project (connection + cwd).** Finer-grained, but a model choice is
  about the agent's models more than about one working directory, and the
  list would be both sparser and slower to learn the user's habit. Rejected
  for per-connection.
- **Seeding from opened sessions.** The most recently _used_ model, not the
  most recently _chosen_ — but opening an old session to read it would
  silently change the default, and a new session would overwrite the memory
  with the agent's default before it could be applied. Rejected for
  picks-only.
- **Frequency-ordered ("top") rather than recency-ordered.** "Top 5" reads as
  counts, but counts make the list stale when models churn and say less than
  recency about what the user is likely to want next. The newest-first list
  is capped at five either way.
- **Storing value names for display.** Agents rename values ("Sonnet 4.5");
  the id is the stable key. Names render from the option's current offered
  values, which is also what proves a pick is still live.
