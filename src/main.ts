/** Browser entry point: bootstraps the root component with the app providers. */

import { bootstrapApplication } from '@angular/platform-browser';
import { appConfig } from './app/app.config';
import { App } from './app/app';

const hashRouting = document.querySelector('base[data-hash-routing]') !== null;
if (hashRouting) {
  const base = new URL(document.baseURI);
  const { pathname, search, hash } = window.location;
  const route = pathname.slice(base.pathname.length);
  if (pathname.startsWith(base.pathname) && route) {
    // Convert a path-based bookmark before the router reads it. Keep the raw
    // percent-encoded path so the working directory stays a single segment.
    base.hash = '/' + route + search + hash;
    window.history.replaceState(window.history.state, '', base);
  }
}

bootstrapApplication(App, appConfig(hashRouting)).catch((err) => console.error(err));
