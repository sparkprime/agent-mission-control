# Recent models

## Context

Every new session started on the agent's default model, so picking a model was
part of creating a session: the model the user works with had to be chosen
again each time. ACP offers no way to send configuration with `session/new` —
only `cwd` is passed, and the create response arrives with defaults already
chosen — so the "previously used model" cannot come from the agent: the
session list carries no configuration, and at creation time no session exists
yet to ask. The browser must remember it.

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

**What consumes it.**

- _New sessions_ (`SessionStore.applyRememberedModels`): after `session/new`
  returns the agent's option list, the newest pick each model-category option
  still offers is applied with the same `session/set_config_option` the
  config bar sends — before the redirect, so the session is born on the model.
  Picks the create response retires — the option is gone, or the value no
  longer listed — are dropped from the list; an option that lists no values
  proves nothing either way, so its picks stay but are never sent, because
  only a listed value is verifiably pickable. An agent that refuses a pick
  leaves the session on its default and the list alone: the picker hides
  what the agent does not offer anyway. Degrade, don't break.
- _The model picker_ (`ConfigBar.recentItems`): the picks for the option,
  still offered and the current value excepted (its own group already checks
  it), head the list as a "Recent" group above the agent's own groups.

v1's synthesised `mode` option is category `mode` and is never touched; a
v1 agent's own model-category options are remembered like anyone else's.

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
- **Sending configuration with `session/new`.** Not in ACP. The workaround —
  create, then `session/set_config_option` — is exactly what the config bar
  already does for a manual pick, so the agent sees nothing new.
- **Frequency-ordered ("top") rather than recency-ordered.** "Top 5" reads as
  counts, but counts make the list stale when models churn and say less than
  recency about what the user is likely to want next. The newest-first list
  is capped at five either way.
- **Storing value names for display.** Agents rename values ("Sonnet 4.5");
  the id is the stable key. Names render from the option's current offered
  values, which is also what proves a pick is still live.
