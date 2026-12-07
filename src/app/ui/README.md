# src/app/ui

Presentational pieces shared by the screens: the Markdown pipeline, code blocks, diffs, terminal output, icons, a menu, and a few pure helpers. The layer rules (plain data in, no state) are in [../README.md](../README.md).

## What is here

- **The Markdown pipeline.** `markdown.ts` is the component. `highlight.ts` is the Shiki service that it and `code-block.ts` share. `code-block.ts` is for text that is not Markdown (raw JSON, for instance) and has the same chrome as the code blocks Markdown produces.
- **Renderers for non-Markdown content.** `diff-view.ts` for file changes, `ansi-output.ts` for terminal output.
- **`text-runs.ts`.** Joins adjacent text blocks before rendering. Anything that renders a list of ACP content blocks goes through it, because streamed messages arrive as arbitrary fragments that must be joined before Markdown can make sense of them.
- **`icon.ts`, `menu.ts`, `picker.ts`, `format.ts`, `live-clock.ts`.** The icon set, an anchored menu service, a value picker for long option lists, pure formatting functions, and the shared once-a-second clock every ticking elapsed display reads.

The classes these components emit (`.md`, `.code-block`, `.term`, `.diff-table`, the menu and overlay chrome) are styled globally in [../../styles.scss](../../styles.scss), for the reason given in [../../README.md](../../README.md).

## Untrusted content

Everything agents send is untrusted. This directory enforces the part of that which concerns rendering, and the Content Security Policy in `index.html` backs it up.

- Agent text becomes markup in exactly one place, `app-markdown`. Diffs, terminal output, code text and every other string a caller shows are interpolated as text nodes, or escaped before they reach `innerHTML`.
- `app-markdown` sanitises every block with DOMPurify. Raw HTML in the Markdown is sanitised rather than rejected. Links open in a new tab with `rel="noopener noreferrer"`, show their target as a tooltip, and ask for confirmation unless the scheme is `http` or `https`. Remote images are not fetched: a "Load image" button shows the full URL, and the image is requested only after a click. Images with embedded `data:` URLs render directly. Nothing else in agent HTML can make a request either: media tags and `poster` are dropped, `src` survives only on `img`, and inline `style` is cut down to colour and text-style properties (`safeStyle`), which cannot take a URL.
- `icon.ts` injects trusted HTML, so its icon table must stay a constant and never contain agent output. See its header.
- Nothing rendered here acts on its own: no handler navigates, changes settings or sends a request in response to agent content. The only handlers are explicit clicks on copy, expand, load and link controls.

### Which fields are Markdown

This is the caller's decision, and the components cannot check it. Markdown is for free-form prose that ACP defines as Markdown. `app-markdown` renders agent messages, thoughts, plan entries, compaction summaries and permission-request descriptions. Everything else is plain text and must stay so: user messages, tool-call titles and text content, notices, error text, and names and labels of all kinds. Don't pass a title or an error message to `app-markdown`, and don't build HTML strings for any field.

## Shared behaviour

- A code block of more than 300 lines is collapsed behind a "Show all" button, in both Markdown and `app-code-block`.
- Highlighting follows the theme and may appear late: it loads asynchronously and degrades to plain text. See `highlight.ts`.

## Accessibility

Icons are `aria-hidden`, so an icon-only button needs a label from its caller. The menu is built from buttons with `role="menuitem"`, and closes on Esc; it does not move focus into the panel or support arrow keys. The picker (`picker.ts`, the config bar's value pills) does both: it takes focus and answers ↑/↓/Enter/Esc, and grows a filter box when the list is long. Motion is reduced globally in `styles.scss`.
