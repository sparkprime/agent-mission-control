# The transcript is not virtualised

## Context

A session can have thousands of entities. Rendering all of them costs layout and paint time on every scroll and every expansion, and the first render after a replay is the heaviest moment of all: `SessionModel.publishReplay` sets the whole timeline in one write, so `features/session/transcript/transcript.ts` builds a segment for every entity and Angular renders the lot in a single pass. A very large session makes that one pass heavy (seconds). The long-session specs raise the long-task budget for exactly this reason.

The transcript also leans on having every entity in the DOM. Scroll position is saved and restored by entity key (`data-key`), prompt navigation (Alt+Up / Alt+Down) walks the `.entity.prompt` elements, and entity heights are unknowable until rendered: tool calls expand, markdown streams, code blocks highlight after first paint.

## Decision

Keep every entity in the DOM, and let the browser skip the work for the ones off-screen. Each entity wrapper carries `content-visibility: auto` with `contain-intrinsic-size: auto 60px` (see `.entity` in `src/styles.scss`). Skipped entities cost no layout or paint, the browser remembers the real height of any it has rendered, and in-page search and anchor scrolling keep working.

This does not reduce the first render. Publishing a replayed session still renders the whole transcript in one pass, and that is the known limit. Real virtualisation is the eventual answer if measurements on real sessions show that pass to be a problem, but it is not worth its cost before then.

## Alternatives considered

- **A virtual scroller (CDK or hand-rolled windowing).** It would bound the first render, but entities have variable and changing heights, so scroll position, "stay at the bottom" and anchor stability all become estimates that drift. Key-based scroll restore and prompt navigation would have to be rebuilt on top of an index-to-offset map instead of the DOM.
- **Rendering the replay in chunks after publishing.** It would shorten the long task, but the transcript would grow under the reader and the scroll anchor would have to chase it. It was not pursued without evidence that the single pass hurts in practice.
- **Doing nothing.** Fine for small sessions, but every scroll and expansion in a large one would pay for the whole document.
