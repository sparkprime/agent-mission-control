# An expanded project previews its recent sessions

## Context

A project holds hundreds of sessions, and the rail listed every one of an expanded project. Scanning a project meant scrolling past rows no scan reads; comparing two projects meant collapsing one to reach the other; and with several connections, each with many projects, the tree's own point — see where work is happening at a glance — was lost to depth.

The obvious fix, a flat list of sessions, fails twice. A row naming its session alone no longer says which project or connection it belongs to. A row that does ("connection · project · title") spends more width than the rail has — same-named projects across connections need the connection named too — and the rail is a resizable column that shares the screen with a transcript.

## Decision

An expanded project shows a preview: its ten most recent root rows, newest first, with a "Show all" row beneath them. "Show all" is the project's second expansion state; the count it states is exact when the listing holds every session ("Show all 237 sessions"), and just "Show all sessions" when older pages remain on the agent and any count would be a guess. The project's paged "More" appears only in the full view, so the preview keeps a single affordance.

The full view is transient. It lives in the runtime's memory (`ConnectionRuntime.fullyShownProjects`), not the tab document, and ends when the project collapses or the tab reloads. A full view is asked for once — to find one old session — and nothing should make the rail re-flood with it on every later load; the project's chevron, collapse and expand, is the way back.

The session this tab has open never falls out of the preview: when the preview would cut it, its row — or the parent row of the subagent open under it, whose group the reveal opens — is appended to the ten. The reveal on opening a session must land on a visible row, and the append keeps that promise without expanding anything.

## Alternatives considered

- **A flat list of every session.** Session-only rows lose the project; prefixed rows cost more width than the rail has, and still need the connection named for same-named projects on different connections.
- **Persisting the full view.** One dig through a project's history would flood the rail on every load until undone. The preview self-heals; the cost is asking again for a dig that outlives a collapse, an acceptable trade when the dig is rare and the chevron is one click.
- **A finder over every connection's listed sessions.** Reaches a session without knowing its project, which the tree cannot; but it is a new surface with its own ranking and rendering questions, and it does not by itself make the tree scannable. The preview does, so it came first; the finder is roadmap (`docs/roadmap.md`).
