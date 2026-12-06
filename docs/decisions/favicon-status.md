# Live favicon status

## Context

Each session lives in its own tab, and a tab strip shows a tab as an icon and a short title. Two facts about the session a tab shows are worth a glance across tabs: whether the agent is working, and whether it stopped in a way the user has to look at. The standard icon already carries a satellite — the tracked object — so recolouring that one element answers both questions without covering the logo with a badge.

## Decision

**What the icon shows.** The favicon is a live status badge for the session this tab shows, painted whether the tab is visible or not:

- **green satellite** (`favicon-busy`) while a turn runs;
- **red** (`favicon-error`) when the last turn stopped uncleanly — any stop reason but `end_turn`, so `error`, `refusal`, `cancelled` and the two limit stops all read the same: the turn did not end on its own terms;
- **the standard amber satellite** otherwise: idle, a pending request, or no session open. "Needs you" is deliberately the unmarked state — idle and a pending permission request both mean the user's next move is in that tab, and telling them apart is what the title prefix and the transcript are for.

Red clears itself when the next turn starts, because the running report resets the stop reason; no explicit clearing exists. `features/session/attention.ts` derives the state from the open session and swaps the `link[rel~='icon']` hrefs between variants that `scripts/icons/build-icons.mjs` generates from the same source as every other icon, so the palette lives in one place.

**What stays hidden-tab.** The title prefix ("⚠ Input needed · ", "✓ Done · ") and the OS notification interrupt, so they flag only on transitions observed while the tab is hidden and clear when it becomes visible. The icon only informs, so it is always live. The channels differ in granularity on purpose: the prefix distinguishes _input_ from _done_, which the icon's three states do not.

## Alternatives considered

- **Hidden-tab transitions only, like the prefix.** The icon would stay standard while the tab is visible and flag on background transitions. "Busy" is a continuous state, not a transition: a turn already running when the tab goes to the background would never flag, and that is precisely the fact worth showing. Rejected for always-live.
- **A colour per stop reason.** Red for `error`, grey for `cancelled`, amber for `refusal`… a 16px tab icon supports roughly three reliably distinguishable colours, and the reasons already have words in the header pill and the transcript. One red for every unclean stop; the words carry the detail.
- **A canvas-drawn badge over the logo.** Drawing the dot at runtime covers the standard icon and moves the palette into code. Generated variants keep the palette with the SVG sources and swap whole files.
- **Connection loss as a fourth state.** A dropped socket is the rail's and the error pane's story — the open session shows why it is dead — while the icon reports what the session's own turn did, and `stopReason` is exactly that.
