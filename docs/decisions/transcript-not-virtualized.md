# The transcript is not virtualised

## Context

A session can have thousands of entities. Rendering all of them costs layout and paint time on every scroll and every expansion, and the first render after a replay is the heaviest moment: `SessionModel.publishReplay` sets the whole timeline in one write, so Angular renders every entity in a single pass that takes seconds for a very large session. The long-session specs raise the long-task budget for exactly this reason.

The transcript leans on every entity being in the DOM: scroll position is restored by entity key (`data-key`), prompt navigation walks the `.entity.prompt` elements, and entity heights are unknowable until rendered, since tool calls expand, markdown streams and code blocks highlight after first paint.

## Decision

Keep every entity in the DOM, and let the browser skip the work for the ones off-screen. Each entity wrapper carries `content-visibility: auto` with `contain-intrinsic-size: auto 60px` (see `.entity` in `src/styles.scss`). Skipped entities cost no layout or paint, the browser remembers the real height of any it has rendered, and in-page search and anchor scrolling keep working.

The first render of a replayed session is not reduced: the whole transcript renders in one pass, and that is the known limit. Real virtualisation is the answer if measurements on real sessions show that pass to be a problem; before then it is not worth its cost.

## Alternatives considered

- **A virtual scroller (CDK or hand-rolled windowing).** It bounds the first render, but entities have variable and changing heights, so scroll position, "stay at the bottom" and anchor stability all become estimates that drift. Key-based scroll restore and prompt navigation would have to be built on an index-to-offset map instead of the DOM.
- **Rendering the replay in chunks after publishing.** It shortens the long task, but the transcript grows under the reader and the scroll anchor has to chase it. Worth doing only with evidence that the single pass hurts in practice.
- **Doing nothing.** Fine for small sessions, but every scroll and expansion in a large one pays for the whole document.
