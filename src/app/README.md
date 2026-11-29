# src/app

The Angular application. The README at the repository root states the strategy; this level describes how the code is organised to carry it out.

## Stack

Standalone components, signals and zoneless change detection. There are no NgModules, and RxJS appears only as `toSignal` over the router's observables. `@angular/cdk` supplies overlays, menus and focus management. Third-party libraries are chosen for one job each: `marked` and `dompurify` for markdown, `shiki` for highlighting, `diff` for hunks.

## Layers

```
core/      knows ACP and owns all state; no components, no routing
features/  screens; read state from core, call into it, render it
ui/        presentational pieces; take plain data and know nothing of state
```

- `core/` imports nothing from `features/` or `ui/`. Inside it, `acp/` is the only code that knows wire formats, and `acp/model/` imports nothing from the app at all.
- `features/` talk to the protocol only through `core/state`. The one exception is `features/connections`, whose Test action opens a throwaway connection of its own.
- `ui/` takes plain data. It may import the data _types_ from `core/acp/model`, nothing else from `core/`.

## Information architecture

```
Connection   one ws(s) URL, one agent
 └─ Project  a working directory on that agent's host
     └─ Session  one conversation
```

Connections are the only one of the three the browser stores. Projects and sessions are whatever the agent lists; see `core/state/project-index.ts` for how a project is derived.

## Entry points

- `app.config.ts` provides the router and global error listeners.
- `app.routes.ts` is the URL map and the best place to start reading.
- `app.ts` is the root component. It applies the theme and density preferences and renders `features/shell`, which hosts every routed screen.
