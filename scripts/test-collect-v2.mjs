import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

// Collect v2: tracking pixel, consented visitor token, GA4 server-side
// forwarding and the first-party proxy. Runs the real collector worker and
// the real proxy worker in Miniflare with local D1; Google is simulated in
// outboundService. No network, no credentials.

const migrations = new URL('../apps/platform/api/src/db/migrations/', import.meta.url);
const collection = 'https://collector.example.test';
const proxyOrigin = 'https://proxy.example.test';
const siteDomain = 'example.test';
const siteKey = 'pb_live_collectv2';
const otherDomain = 'second.example.test';
const otherKey = 'pb_live_collectv2b';
const visitorToken = 'a8f3c2e1-4b5d-6c7e-8f9a-0b1c2d3e4f5a';

// The collector runs inside workerd, whose globals are NOT Node's: captured
// records live in the worker's module scope and are read back through a
// test-only path the wrapper serves before the app sees the request.
async function bundleCollector() {
  const { outputFiles } = await build({
    stdin: {
      contents: `import app from './apps/platform/collect/src/index.ts';
        const captured = [];
        export default { async fetch(request, env, ctx) {
          const url = new URL(request.url);
          if (url.pathname === '/__test/records') {
            if (url.searchParams.get('reset') === '1') captured.length = 0;
            return new Response(JSON.stringify(captured));
          }
          return app.fetch(
            // Miniflare stamps every request with a mock cf from an OVH
            // datacenter ASN, which the bot classifier correctly flags as a
            // hosting network. Tests exercise the real classifier through the
            // User-Agent instead, so the cf blob is dropped here.
            new Request(request.url, {
              method: request.method,
              headers: request.headers,
              body: request.body,
              redirect: 'manual',
            }),
            {
              ...env,
              EVENTS: { send: async rows => { captured.push(...rows); } },
              LIVE: { idFromName: () => 'stub', get: () => ({ record: async () => {} }) },
            }, ctx);
        } };`,
      resolveDir: process.cwd(),
      sourcefile: 'collect-v2-test.ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    target: 'es2022',
    external: ['cloudflare:*', 'node:*'],
  });
  return outputFiles[0].text;
}

async function bundleProxy() {
  const proxyCode = await readFile(new URL('../installer/proxy.mjs', import.meta.url), 'utf8');
  const { outputFiles } = await build({
    stdin: {
      contents: proxyCode,
      resolveDir: process.cwd(),
      sourcefile: 'proxy-test.ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    target: 'es2022',
  });
  return outputFiles[0].text;
}

async function applyMigrations(db) {
  const files = (await readdir(migrations)).filter(file => file.endsWith('.sql')).sort();
  for (const file of files) {
    const text = await readFile(new URL(file, migrations), 'utf8');
    const statements = text
      .split('--> statement-breakpoint')
      .map(part => part.trim())
      .filter(Boolean);
    await db.batch(statements.map(sql => db.prepare(sql)));
  }
}

async function seedLegacySite(db, { siteId, domain, key }) {
  const owner = 'owner-' + siteId;
  await db.batch([
    db.prepare('INSERT INTO users (id, email) VALUES (?, ?)').bind(owner, owner + '@example.test'),
    db.prepare(
      `INSERT INTO sites (id, user_id, name, domain, timezone) VALUES (?, ?, ?, ?, 'UTC')`
    ).bind(siteId, owner, 'Site ' + siteId, domain),
    db.prepare(`INSERT INTO api_keys (id, site_id, user_id, key) VALUES (?, ?, ?, ?)`).bind(
      'key-' + siteId,
      siteId,
      owner,
      key
    ),
  ]);
}

async function waitFor(predicate, label) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(false, 'Timed out waiting for: ' + label);
}

const browserUA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

const google = { calls: [] };

async function startStack(t, { name, d1 }) {
  const [collectorScript, proxyScript] = await Promise.all([bundleCollector(), bundleProxy()]);
  const upstream = { calls: [] };
  const miniflare = new Miniflare({
    workers: [
      {
        name: 'collector',
        modules: [{ type: 'ESModule', path: 'collector.mjs', contents: collectorScript }],
        compatibilityDate: '2026-06-01',
        compatibilityFlags: ['nodejs_compat'],
        d1Databases: { DB: d1 },
        ratelimits: { RATE_LIMIT: { namespace_id: name, simple: { limit: 6000, period: 60 } } },
        bindings: { VISITOR_HASH_SECRET: 'test-only-collect-v2-salt', ENVIRONMENT: 'test' },
        async outboundService(request) {
          const url = new URL(request.url);
          if (url.host === 'www.google-analytics.com') {
            google.calls.push({
              path: url.pathname,
              measurementId: url.searchParams.get('measurement_id'),
              apiSecret: url.searchParams.get('api_secret'),
              body: JSON.parse(await request.text()),
            });
            return new Response(null, { status: 204 });
          }
          return new Response(null, { status: 404 });
        },
      },
      {
        name: 'proxy',
        modules: [{ type: 'ESModule', path: 'proxy.mjs', contents: proxyScript }],
        compatibilityDate: '2026-06-01',
        compatibilityFlags: ['nodejs_compat'],
        bindings: { TARGET: collection, SCRIPT_PATH: '/js/counter.js' },
        async outboundService(request) {
          upstream.calls.push({ url: new URL(request.url), body: await request.text() });
          if (new URL(request.url).pathname === '/t.js') {
            return new Response('/* tracker */', {
              status: 200,
              headers: { 'Content-Type': 'application/javascript' },
            });
          }
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      },
    ],
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database('DB', 'collector');
  await applyMigrations(db);
  await seedLegacySite(db, { siteId: 'site-v2', domain: siteDomain, key: siteKey });
  await seedLegacySite(db, { siteId: 'site-v2b', domain: otherDomain, key: otherKey });
  // dispatchFetch routes any host to the FIRST worker; with two workers the
  // proxy must be addressed through its own worker handle.
  const collectorWorker = await miniflare.getWorker('collector');
  const proxyWorker = await miniflare.getWorker('proxy');
  const fetchCollector = (path, init = {}) =>
    collectorWorker.fetch(collection + path, {
      headers: { 'user-agent': browserUA, ...(init.headers || {}) },
      ...init,
    });
  return {
    miniflare,
    upstream,
    db,
    fetchCollector,
    records: async () => JSON.parse(await (await fetchCollector('/__test/records')).text()),
    resetRecords: async () => {
      await fetchCollector('/__test/records?reset=1');
    },
    fetchProxy: (path, init = {}) => proxyWorker.fetch(proxyOrigin + path, init),
  };
}

test('collect v2: pixel, visitor token, GA4 forwarding and proxy', async t => {
  const stack = await startStack(t, { name: '1002', d1: 'collect-v2' });
  const { db, fetchCollector, fetchProxy, upstream, records, resetRecords } = stack;
  const pageview = (extra = {}) => ({
    t: 'pageview',
    s: siteKey,
    p: '/',
    h: siteDomain,
    ...extra,
  });

  await t.test('pixel records a pageview and serves a transparent GIF', async () => {
    await resetRecords();
    const response = await fetchCollector(
      `/api/pixel.gif?s=${siteKey}&p=%2Femail-welcome&r=https%3A%2F%2Fref.example%2F`
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/gif');
    assert.equal(response.headers.get('cache-control'), 'no-store, max-age=0');
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.equal(bytes.length, 42);
    assert.equal(String.fromCharCode(...bytes.slice(0, 6)), 'GIF89a');
    const record = await waitFor(
      async () => (await records()).find(r => r.pathname === '/email-welcome'),
      'pixel record'
    );
    assert.equal(record.event_type, 'pageview');
    assert.equal(record.site_id, 'site-v2');
    assert.equal(record.hostname, siteDomain);
    assert.equal(record.referrer_hostname, 'ref.example');
    assert.match(record.visitor_id, /^[a-f0-9]{16}$/);
  });

  await t.test('pixel accepts a Plausible-style domain instead of a site key', async () => {
    await fetchCollector(`/api/pixel.gif?d=${siteDomain}&p=%2Fpixel-domain`);
    const record = await waitFor(
      async () => (await records()).find(r => r.pathname === '/pixel-domain'),
      'domain pixel record'
    );
    assert.equal(record.site_id, 'site-v2');
  });

  await t.test('pixel honors DNT and unknown sites, and drops bots', async () => {
    const before = (await records()).length;
    await fetchCollector(`/api/pixel.gif?s=${siteKey}&p=%2Fdnt`, { headers: { dnt: '1' } });
    await fetchCollector('/api/pixel.gif?s=pb_live_nope&p=%2Funknown');
    await fetchCollector(`/api/pixel.gif?s=${siteKey}&p=%2Fbot`, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' },
    });
    await waitFor(
      async () => {
        const list = await records();
        return list.length === before ? true : undefined;
      },
      'quiet period'
    );
    assert.equal((await records()).length, before, 'no record for DNT, unknown site or bot');
  });

  await t.test('consented visitor token hashes to a stable visitor id', async () => {
    await fetchCollector('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify(pageview({ p: '/one', vid: visitorToken })),
    });
    await fetchCollector('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify(pageview({ p: '/two', vid: visitorToken })),
    });
    await fetchCollector('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify(pageview({ p: '/three' })),
    });
    const list = await waitFor(
      async () => {
        const all = await records();
        return all.some(r => r.pathname === '/three') ? all : undefined;
      },
      'token records'
    );
    const withToken = list.filter(r => r.pathname === '/one' || r.pathname === '/two');
    assert.equal(withToken[0].visitor_id, withToken[1].visitor_id);
    const withoutToken = list.find(r => r.pathname === '/three');
    assert.notEqual(withoutToken.visitor_id, withToken[0].visitor_id);
    // The raw token never reaches the sinks.
    assert.ok(list.every(r => !JSON.stringify(r).includes(visitorToken)));
  });

  await t.test('GA4 forwarding replays only consented events to Google', async () => {
    google.calls.length = 0;
    await db
      .prepare(
        `INSERT INTO ga4_forwarding (site_id, measurement_id, api_secret, enabled, updated_at)
         VALUES ('site-v2', 'G-TEST12345', 'test-api-secret-0123456789', 1, 0)`
      )
      .run();
    await fetchCollector('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify(pageview({ p: '/consented-page', cs: 1, vid: visitorToken })),
    });
    await fetchCollector('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify(pageview({ p: '/not-consented' })),
    });
    await fetchCollector('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({
        t: 'event',
        s: siteKey,
        p: '/consented-page',
        h: siteDomain,
        en: 'Signup Complete!',
        ep: '{"plan":"pro"}',
        cs: 1,
      }),
    });
    await waitFor(() => google.calls.length === 2, 'two GA4 forwards');
    const [pageView, custom] = google.calls;
    for (const call of google.calls) {
      assert.equal(call.path, '/mp/collect');
      assert.equal(call.measurementId, 'G-TEST12345');
      assert.equal(call.apiSecret, 'test-api-secret-0123456789');
    }
    assert.equal(pageView.body.events[0].name, 'page_view');
    assert.equal(
      pageView.body.events[0].params.page_location,
      `https://${siteDomain}/consented-page`
    );
    assert.match(pageView.body.client_id, /^[a-f0-9]{16}$/);
    assert.equal(custom.body.events[0].name, 'Signup_Complete_');
    // The unconsented pageview never reached Google.
    assert.ok(
      !google.calls.some(call =>
        call.body.events.some(e => (e.params.page_location || '').includes('/not-consented'))
      )
    );
  });

  await t.test('a site without forwarding enabled never contacts Google', async () => {
    google.calls.length = 0;
    // enabled = 0: configured but off, on the second site.
    await db
      .prepare(
        `INSERT INTO ga4_forwarding (site_id, measurement_id, api_secret, enabled, updated_at)
         VALUES ('site-v2b', 'G-OFF123456', 'test-api-secret-0123456789', 0, 0)`
      )
      .run();
    await fetchCollector('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({
        t: 'pageview',
        s: otherKey,
        p: '/',
        h: otherDomain,
        cs: 1,
      }),
    });
    await waitFor(
      async () => (await records()).some(r => r.site_id === 'site-v2b'),
      'second site record'
    );
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(google.calls.length, 0);
  });

  await t.test('proxy serves the renamed script and forwards events and pixels', async () => {
    const script = await fetchProxy('/js/counter.js');
    assert.equal(script.status, 200);
    assert.match(script.headers.get('content-type') || '', /javascript/);
    assert.match(await script.text(), /tracker/);
    assert.equal(upstream.calls.at(-1).url.pathname, '/t.js');

    const body = pageview();
    await fetchProxy('/api/event', {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify(body),
    });
    assert.equal(upstream.calls.at(-1).url.pathname, '/api/event');
    assert.deepEqual(JSON.parse(upstream.calls.at(-1).body), body);

    await fetchProxy('/api/pixel.gif?s=x&p=%2Fvia-proxy');
    assert.equal(upstream.calls.at(-1).url.pathname, '/api/pixel.gif');
    assert.equal(upstream.calls.at(-1).url.searchParams.get('p'), '/via-proxy');

    const blocked = await fetchProxy('/wp-admin/setup-config.php');
    assert.equal(blocked.status, 404);
    const badMethod = await fetchProxy('/api/event', { method: 'OPTIONS' });
    assert.equal(badMethod.status, 405);
  });
});

// ---------------------------------------------------------------------------
// Browser-side: the consent wrapper marks events cs=1, sets the visitor
// cookie only after consent, and falls back to the pixel when fetch and
// sendBeacon are both unavailable.
// ---------------------------------------------------------------------------

function simulatedConsentPage({ script, choice, fetchMode = 'ok' }) {
  const events = [];
  const pixels = [];
  const cookies = [];
  let cookie = '';
  const element = () => {
    const el = new EventTarget();
    el.style = {};
    el.children = [];
    el.parent = null;
    el.setAttribute = (name, value) => {
      el[name] = value;
    };
    el.append = (...kids) => {
      for (const kid of kids) {
        kid.remove?.();
        el.children.push(kid);
        kid.parent = el;
      }
    };
    el.remove = () => {
      if (el.parent) el.parent.children.splice(el.parent.children.indexOf(el), 1);
      el.parent = null;
    };
    el.contains = node => {
      let cur = node;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parent;
      }
      return false;
    };
    el.attachShadow = () => {
      const root = element();
      root.activeElement = null;
      return root;
    };
    el.focus = () => {};
    return el;
  };
  const document = new EventTarget();
  Object.defineProperties(document, {
    readyState: { value: 'complete' },
    documentElement: { value: { lang: 'fr' } },
    body: { value: element() },
    referrer: { value: '' },
    createElement: { value: () => element() },
    querySelector: { value: () => null },
    cookie: {
      get: () => cookie,
      set: value => {
        cookies.push(value);
        cookie = value.includes('Max-Age=0;') ? '' : value.split(';')[0];
      },
    },
    currentScript: {
      value: {
        src: collection + '/consent-legacy-v1.js',
        dataset: {
          traksLegacy: JSON.stringify({
            siteKey,
            hosts: [siteDomain],
            pages: { '/': '/' },
          }),
        },
        hasAttribute: () => false,
      },
    },
  });
  const client = new EventTarget();
  client.location = new URL('https://' + siteDomain + '/');
  // Timers are recorded, never fired: the deterministic clock of the other
  // suite is not needed here, and an immediately-firing timer would loop.
  client.setTimeout = () => 0;
  client.clearTimeout = () => {};
  const storage = new Map();
  if (choice) storage.set('tomstats-consent-v1', JSON.stringify(choice));
  client.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };
  const session = new Map();
  const sessionStorage = {
    getItem: key => session.get(key) ?? null,
    setItem: (key, value) => session.set(key, value),
    removeItem: key => session.delete(key),
  };
  class Image {
    set src(value) {
      pixels.push(value);
    }
  }
  vm.runInNewContext(
    script,
    {
      window: client,
      document,
      navigator: {},
      location: client.location,
      history: { pushState() {}, replaceState() {} },
      crypto: webcrypto,
      Event,
      CustomEvent,
      URL,
      URLSearchParams,
      sessionStorage,
      MutationObserver: class {
        observe() {}
      },
      Image,
      fetch: (url, init) => {
        if (fetchMode === 'reject') return Promise.reject(new Error('blocked'));
        events.push({ url, body: JSON.parse(init.body) });
        return Promise.resolve({ ok: true });
      },
    },
    { timeout: 5000 }
  );
  return {
    events,
    pixels,
    cookies,
    storage,
    client,
    flush: () => new Promise(resolve => setImmediate(resolve)),
  };
}

// A shared stack for fetching the real consent script (and only that).
test('browser-side consent wrapper behavior', async t => {
  const stack = await startStack(t, { name: '1003', d1: 'collect-v2-shared' });
  const response = await stack.fetchCollector('/consent-legacy-v1.js');
  assert.equal(response.status, 200);
  const script = await response.text();

  await t.test('stored consent sends cs=1 with a cookie visitor token', async () => {
    const page = simulatedConsentPage({
      script,
      choice: { allow: true, until: Date.now() + 86_400_000 },
    });
    await page.flush();
    assert.ok(page.events.length >= 1, 'consented pageview sent');
    for (const event of page.events) {
      assert.equal(event.body.cs, 1);
      assert.match(event.body.vid, /^[a-f0-9-]{36}$/);
      assert.equal(event.body.s, siteKey);
    }
    assert.ok(
      page.cookies.some(
        c => c.startsWith('tomstats-visitor-v1=') && c.includes('Max-Age=15552000')
      )
    );
    const token = page.events[0].body.vid;
    assert.equal(page.events.every(e => e.body.vid === token), true);
  });

  await t.test('refusal sends nothing and sets no cookie', async () => {
    const page = simulatedConsentPage({
      script,
      choice: { allow: false, until: Date.now() + 86_400_000 },
    });
    await page.flush();
    assert.equal(page.events.length, 0);
    assert.equal(page.cookies.length, 0);
  });

  await t.test('blocked fetch falls back to the tracking pixel with consent flags', async () => {
    const page = simulatedConsentPage({
      script,
      choice: { allow: true, until: Date.now() + 86_400_000 },
      fetchMode: 'reject',
    });
    await page.flush();
    await page.flush();
    assert.equal(page.pixels.length, 1);
    const url = new URL(page.pixels[0]);
    assert.equal(url.pathname, '/api/pixel.gif');
    assert.equal(url.origin, collection);
    assert.equal(url.searchParams.get('s'), siteKey);
    assert.equal(url.searchParams.get('p'), '/');
    assert.equal(url.searchParams.get('cs'), '1');
    assert.match(url.searchParams.get('vid'), /^[a-f0-9-]{36}$/);
  });

  await t.test('withdrawal removes the visitor cookie', async () => {
    const page = simulatedConsentPage({
      script,
      choice: { allow: true, until: Date.now() + 86_400_000 },
    });
    await page.flush();
    assert.ok(page.cookies.length >= 1);
    page.events.length = 0;
    page.storage.set(
      'tomstats-consent-v1',
      JSON.stringify({ allow: false, until: Date.now() + 86_400_000 })
    );
    // The banner listens for storage events on the same window; a real
    // browser delivers the cross-tab signal the same way.
    const storageEvent = new Event('storage');
    Object.defineProperty(storageEvent, 'key', { value: null });
    page.client.dispatchEvent(storageEvent);
    await page.flush();
    assert.ok(page.cookies.some(c => c.startsWith('tomstats-visitor-v1=;') && c.includes('Max-Age=0')));
    assert.equal(page.events.length, 0);
  });
});
