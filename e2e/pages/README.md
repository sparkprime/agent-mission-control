# e2e/pages

Page objects: how specs reach the UI. One class per meaningful region (the rail, a connection row, the composer, a dialog), exposing what a user can find and do there: `rail.connection('fake-v2').project('ui').expand()`.

## Rules

- **Locate like a user.** Prefer `getByRole` / `getByLabel` / visible text. That keeps specs readable and doubles as a cheap accessibility check: a control that cannot be found by role and name cannot be found by assistive tech either. Where the app offers no accessible name, fall back to a component tag (`app-message-entity`) or a class, and treat that as a candidate for an accessibility fix in the app rather than a new convention. No `data-testid` is used.
- **A page object may hold** locators, user actions, waits for user-visible state of its region, and accessors for child regions (`RailConnection.project()`).
- **A page object may not hold assertions or scenario logic.** Assertions live in the spec so a failure reads at the assertion site. Page objects do not call `settled()` either: the spec decides when the agent is quiet and what the log must then say (see `e2e/specs/README.md`).
- **`flows.ts` is composition only**: short sequences of page-object actions spanning regions (expand the rail, find a session, click it, wait for the composer or the error pane). It returns what the sequence learned (`OpenedSession`), nothing it asserted.

Rows are found by the title the user reads, never by generated id. Ids that specs need (a session id, a cwd) are parsed from a row's `href` — the session's full address, its `cwd` percent-encoded in the `d/` segment — which is the same link a middle-click would follow.
