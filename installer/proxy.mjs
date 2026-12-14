/**
 * Traks first-party proxy (anti-blocker).
 *
 * A single-file Cloudflare Worker, deployable with nothing but wrangler:
 *   1. npx wrangler init traks-proxy (or any empty directory)
 *   2. copy this file as src/index.js and the wrangler.toml from the guide
 *   3. npx wrangler deploy
 *
 * Point the worker at YOUR subdomain (e.g. analytics.yourdomain.com). It
 * serves the tracker script and the ingest endpoints from your own domain
 * so content blockers, which match known analytics hosts and paths
 * (/t.js, /api/event, plausible.io, umami.is...), see only first-party
 * traffic to your domain. The script path is RENAMABLE (/js/script.js by
 * default, any name you like) - blockers cannot match a name they do not
 * know.
 *
 * Only the paths below are forwarded, so the proxy can never be abused as
 * an open relay to the collector.
 */

const ALLOWED_PATHS = [
  '/t.js',
  '/consent-legacy-v1.js',
  '/measure-v1.js',
  '/measure-consent-v1.js',
  '/api/event',
  '/api/pixel.gif',
  '/api/measure', // prefix: /api/measure/v1...
  '/health',
];

export default {
  async fetch(request, env) {
    const target = (env.TARGET || '').replace(/\/+$/, '');
    if (!target) return new Response('Proxy not configured', { status: 500 });

    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST') {
      return new Response('Method not allowed', { status: 405 });
    }

    // Renamed tracker script: /js/<any name> you configured rewrites to the
    // real /t.js on the collector. Any other path must be explicitly allowed.
    const scriptPath = env.SCRIPT_PATH || '/js/script.js';
    let upstreamPath = url.pathname;
    if (scriptPath && url.pathname === scriptPath) {
      upstreamPath = '/t.js';
    } else if (
      !ALLOWED_PATHS.includes(url.pathname) &&
      !ALLOWED_PATHS.some(prefix => url.pathname.startsWith(prefix + '/'))
    ) {
      // Unknown paths look like any other static file on your site.
      return new Response('Not found', { status: 404 });
    }

    const upstream = new URL(target + upstreamPath + url.search);
    const headers = new Headers(request.headers);
    headers.delete('host'); // the collector signs/limits per its own host
    const proxyRequest = new Request(upstream, {
      method: request.method,
      headers,
      body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
      redirect: 'manual',
    });
    return fetch(proxyRequest);
  },
};
