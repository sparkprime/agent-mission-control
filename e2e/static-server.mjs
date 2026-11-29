#!/usr/bin/env node
/**
 * Serves the build output (`AMC_E2E_DIST`, default the production
 * `dist/agent-mission-control/browser`) with an `index.html` fallback for
 * client routes. Responses are `no-store`, so a rebuild is never masked by a
 * cache.
 *
 * The same build is also mounted under `MOUNT` with `index.html`'s
 * `<base href>` rewritten to it — the one thing the Pages deployment build
 * does differently (`--base-href`) — so specs can drive the app in its
 * deployed shape: served under a path, every URL it hands to the browser
 * must carry that path.
 *
 * Under the mount the server answers the way Pages does. Pages has no SPA
 * rewrites: the deployment copies `index.html` to `404.html`, so a client
 * route loads the app under a 404 status, and the mount without its
 * trailing slash redirects to it. Real files, and the mount's directory
 * index, answer 200, as on Pages. The root leg keeps a plain 200 fallback:
 * the deployed shape is the mounted one, never a bare root.
 */

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PORT = Number(process.env.PORT ?? 4173);
/** The path the GitHub Pages deployment serves the app under. */
const MOUNT = '/agent-mission-control/';
// Resolved from this file's location so the cwd (which Playwright sets to
// the config directory) does not matter.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.resolve(
  HERE,
  '..',
  process.env.AMC_E2E_DIST ?? 'dist/agent-mission-control/browser',
);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    // Pages answers the mount without its trailing slash with a redirect
    // to the canonical one.
    if (url.pathname === MOUNT.slice(0, -1)) {
      res.writeHead(301, { location: MOUNT }).end();
      return;
    }
    // A mounted request is served the same file as the root one; only the
    // document's base differs.
    const mounted = url.pathname.startsWith(MOUNT);
    const internal = mounted ? url.pathname.slice(MOUNT.length - 1) : url.pathname;
    const file = path.normalize(path.join(DIST, decodeURIComponent(internal)));
    if (!file.startsWith(path.resolve(DIST))) {
      res.writeHead(403).end('forbidden');
      return;
    }
    let target = file;
    let route = false;
    try {
      if (!(await stat(file)).isFile()) throw new Error('not a file');
    } catch {
      // Any path that is not a file is a client route.
      target = path.join(DIST, 'index.html');
      route = true;
    }
    let body = await readFile(target);
    if (mounted && path.extname(target) === '.html') {
      // The base tag in whatever exact form the build left it.
      body = Buffer.from(
        body.toString('utf8').replace(/<base\s+href="[^"]*"\s*\/?>/, `<base href="${MOUNT}"/>`),
      );
    }
    // A mounted client route serves the app under the 404 status Pages
    // gives it; the mount's directory index is a real file there, so it
    // answers 200 like any other asset.
    const status = mounted && route && internal !== '/' ? 404 : 200;
    res.writeHead(status, {
      'content-type': MIME[path.extname(target)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('not found');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  process.stdout.write(`static server on http://127.0.0.1:${PORT} serving ${DIST}\n`);
});
