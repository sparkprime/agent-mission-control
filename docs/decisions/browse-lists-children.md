# A browse page lists the node's children

## Context

Clicking a connection name or a project label navigates to a browse page, because navigating must never create a session. The page used to point back at the rail ("choose a session from Sessions"): on a wide screen, where the rail is beside the pane, the pointer was noise; on a phone, where the rail is a hidden panel, following it meant dismissing the page you just arrived on, reopening the panel, and finding the row you already clicked — a dead end a user pays for on every directory they visit.

The old rule behind that shape was "nothing is shown twice": the rail owns all listing. The rule serves the wide layout and fails the narrow one, because a phone cannot show the pane and the rail at once.

## Decision

The browse page is the node's own view. A directory page lists the directory's sessions and the directories nested under it, and offers a New session in that directory; a connection page lists the connection's directories and its recent sessions, and offers the directory picker. Both still create nothing on arrival: a session is created only by an explicit New session action.

The rail remains the map of everything, and the two now show the same children in two shapes. That is the point: the rail is for scanning and jumping, the page is for standing somewhere and seeing what is there. The page also carries the states the rail cannot fit: running and needs-input marks beside sessions, and a paged "More" for directories with more history than the listing fetched.

## Alternatives considered

- **Keep the pointer to the rail.** One source of truth for listing, but a phone user navigating the panel-page loop pays the cost on every visit, and the pane says nothing about the node beyond its path.
- **Move all listing out of the rail.** The rail is the fastest way to jump between sessions; hollowing it out would make every navigation two hops.
