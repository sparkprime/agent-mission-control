import { Routes } from '@angular/router';

/**
 * The URL map. All state needed to restore a screen is in the URL: nothing
 * remembers the last-viewed session, so a reload lands where the URL says.
 * Screens are lazy-loaded, and the rail (part of `features/shell`) survives
 * navigation between them.
 *
 * A session's URL is its full addressing identity: ACP resumes a session by
 * session id *and* working directory, so every route below the connection
 * carries the working directory as a `d/:cwd` path segment. The segment is
 * the `cwd` percent-encoded — the router's serialisation encodes its `/`s,
 * and its parser splits only on literal `/`s. On Pages the router path
 * lives in the URL fragment, so reloads and new tabs fetch the site index.
 * The route puts a local directory into browser history and any link the
 * user copies. See `docs/decisions/session-url-identity.md`.
 *
 * - `/c/:connectionId` and `/c/:connectionId/d/:cwd` are the browse pane:
 *   navigating to a name that is not a session never creates one.
 * - `/c/:connectionId/d/:cwd/new` is the one route that creates a session,
 *   then redirects to it.
 * - Anything unknown redirects to `/`.
 *
 * Routes carry no titles: the document title is owned by
 * `features/shell/title.ts`, which derives it from the route and state.
 */
export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./features/landing/landing.page').then((m) => m.LandingPage),
  },
  {
    path: 'c/:connectionId/d/:cwd/s/:sessionId',
    loadComponent: () => import('./features/session/session.page').then((m) => m.SessionPage),
  },
  {
    path: 'c/:connectionId/d/:cwd/new',
    loadComponent: () =>
      import('./features/session/new-session.page').then((m) => m.NewSessionPage),
  },
  {
    path: 'c/:connectionId',
    loadComponent: () => import('./features/browse/browse.page').then((m) => m.BrowsePage),
  },
  {
    path: 'c/:connectionId/d/:cwd',
    loadComponent: () => import('./features/browse/browse.page').then((m) => m.BrowsePage),
  },
  {
    path: 'connections',
    pathMatch: 'full',
    redirectTo: '/settings',
  },
  {
    path: 'connections/add-project/:connectionId',
    redirectTo: 'settings/add-project/:connectionId',
  },
  {
    path: 'settings',
    loadComponent: () => import('./features/settings/settings.page').then((m) => m.SettingsPage),
  },
  {
    path: 'settings/add-project/:connectionId',
    loadComponent: () =>
      import('./features/projects/add-project.page').then((m) => m.AddProjectPage),
  },
  { path: '**', redirectTo: '/' },
];
