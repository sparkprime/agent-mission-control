# session/header

The one-line header of a session: where it is, what it is called, how much context it has used and whether it is busy. It derives everything from `SessionStore.current`; the title, usage and pill rules are in the header of `header.ts`.

The "+" at its right end starts the next session in the open session's project: a link to the one route that creates a session (`new-session.page.ts`), addressed to the open session's connection and `cwd`. It is a real `<a>`, so middle-click and ctrl-click open the creation in a new tab.

The actions menu's Delete removes the session on the agent and, because this view is the deleted session's own, the view goes with it: to the project it ran in, so no URL is left addressing a session the agent no longer has. `SessionStore.deletedOnAgent` clears what the browser kept for the session.
