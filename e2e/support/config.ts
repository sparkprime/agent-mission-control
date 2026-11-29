/** Constants the static server, the config and the oracles agree on. */

/** The static server's port. */
export const STATIC_PORT = 4173;

/** The only origin the off-origin and failed-request oracles treat as the app. */
export const APP_ORIGIN = `http://127.0.0.1:${STATIC_PORT}`;

/**
 * Label of the build leg this run drives. It does not select anything: the leg
 * is whichever build is in `dist/` (see the README), so this must match it.
 */
export const APP_LEG: 'prod' | 'dev' = process.env.AMC_E2E_APP === 'dev' ? 'dev' : 'prod';
