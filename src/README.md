# src

Everything outside `app/`: what the browser loads first, and the styles every component shares. The application itself, its layers and its entry components are described in [app/README.md](app/README.md).

## Entry point

`index.html` holds only `<app-root>`. `main.ts` bootstraps the root component with the app providers. Static assets (icons) come from `public/`, not from here.

`index.html` carries `<base href="/">`, which the Pages deployment overrides with `--base-href`. The deployment marks the base tag with `data-hash-routing` so `main.ts` selects fragment routing and converts path-based bookmarks before bootstrapping Angular. See [the session URL decision](../docs/decisions/session-url-identity.md).

`index.html` also carries the Content Security Policy as a `<meta>` tag. The reasoning for each non-obvious directive is in the comment above the tag, next to the policy it explains. Because the policy forbids inline scripts, the build must not emit any: the production configuration in `angular.json` turns off Angular's critical-CSS inlining for that reason.

## Global styles

`styles.scss` is the only global stylesheet. It holds three kinds of thing:

- **Tokens.** Colours, radii, spacing and type sizes as CSS custom properties on `:root`. Components use these, so themes and density work without touching them. Colour is exceptional: green marks the user's own words — the message band in the transcript, the focus of a text entry — and the primary button; orange means progress is blocked or at risk; red means failure. Everything else, including status, running and hover, is monochrome, so long transcripts stay easy on the eye. The diff's red and green are data, like syntax highlighting, not highlighting.
- **Theme and density.** Light and dark are two token sets (`light-tokens`, `dark-tokens`). With no `data-theme` attribute on `<html>`, the theme follows `prefers-color-scheme`; `data-theme="light"` or `"dark"` overrides it. `data-density="compact"` tightens the spacing tokens and the base font size; without it the layout is comfortable. The app sets the attributes from the stored preferences; the stylesheet only reacts to them.
- **Shared primitives and chrome.** Buttons, inputs, chips and badges, the focus ring, and the classes for markdown, code blocks, terminal output, diffs, menus and overlays. The last group has to be global: the markup of agent Markdown and of highlighted code is built as an HTML string and inserted with `innerHTML`, so a component's encapsulated styles never reach it. The `ui/` components that produce those classes are described in [app/ui/README.md](app/ui/README.md).

Accessibility rules that live here rather than in a component:

- Every focusable element gets the same visible `:focus-visible` outline.
- `prefers-reduced-motion: reduce` cuts every transition and animation to almost no time, for all components at once, so components need no motion checks of their own. The durations are shortened rather than removed, so events such as `transitionend` still fire. An infinite animation is cut to a single iteration as well: at the shortened duration it would cycle a thousand times a second, and the busy spinner would strobe at the display's frame rate instead of calming down.
- `.sr-only` hides content visually while leaving it available to screen readers.

`.entity` (a transcript row) uses `content-visibility: auto`, so rows scrolled out of view skip layout and paint. This keeps long transcripts cheap without a virtualised list.
