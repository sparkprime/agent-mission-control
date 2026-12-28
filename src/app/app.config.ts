import { ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import {
  provideRouter,
  withComponentInputBinding,
  withHashLocation,
  withInMemoryScrolling,
} from '@angular/router';
import { routes } from './app.routes';

/**
 * Application providers. The router's own scroll restoration is off: the session
 * transcript manages its scroll position itself.
 */
export function appConfig(hashRouting: boolean): ApplicationConfig {
  return {
    providers: [
      provideBrowserGlobalErrorListeners(),
      provideRouter(
        routes,
        withComponentInputBinding(),
        withInMemoryScrolling({ scrollPositionRestoration: 'disabled' }),
        ...(hashRouting ? [withHashLocation()] : []),
      ),
    ],
  };
}
