import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

const dashboard = 'https://stats.example.test';
const callback = '/api/ga4/callback';
const scope = 'https://www.googleapis.com/auth/analytics.readonly';
const fakeSigningSecret = 'test-fixture-signing-key-not-a-production-secret';
const migrations = new URL('../apps/platform/api/src/db/migrations/', import.meta.url);

const row = (metrics, dimension) => ({
  metricValues: metrics.map(value => ({ value: String(value) })),
  ...(dimension ? { dimensionValues: [{ value: dimension }] } : {}),
});

async function setup(t) {
  const { outputFiles } = await build({
    stdin: {
      contents: `import app from './apps/platform/api/src/index.ts';
        export default { fetch(request, env, ctx) {
          return app.fetch(request, {
            ...env, GA4_ENABLED: request.headers.get('x-test-disabled') ? 'false' : 'true',
            GA4_COMPARE_ENABLED: request.headers.get('x-test-compare') === '1' ? 'true' : 'false',
          }, ctx);
        } };`,
      resolveDir: process.cwd(),
      sourcefile: 'ga4-test.ts',
    },
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'browser',
    conditions: ['workerd', 'worker', 'browser'],
    target: 'es2022',
    external: ['cloudflare:*', 'node:*'],
  });
  const calls = { tokens: [], admin: [], reports: [] };
  let revoked = false;
  let denyReports = false;
  let quota = false;
  let refreshBarrier;
  let googleReports;
  const miniflare = new Miniflare({
    modules: [{ type: 'ESModule', path: 'ga4-worker.mjs', contents: outputFiles[0].text }],
    compatibilityDate: '2026-06-01',
    compatibilityFlags: ['nodejs_compat'],
    d1Databases: { DB: 'ga4-test' },
    bindings: {
      GA4_REDIRECT_URI: dashboard + callback,
      GA4_TOKEN_KEY: randomBytes(32).toString('base64url'),
      GA4_CLIENT_ID: 'dummy-client.apps.googleusercontent.com',
      GA4_CLIENT_SECRET: 'test-fixture-oauth-secret',
      BETTER_AUTH_SECRET: fakeSigningSecret,
      ENVIRONMENT: 'production',
    },
    async outboundService(request) {
      const url = new URL(request.url);
      if (url.href === 'https://oauth2.googleapis.com/token') {
        const input = new URLSearchParams(await request.text());
        calls.tokens.push(input);
        if (input.has('refresh_token') && refreshBarrier) await refreshBarrier;
        if (revoked)
          return Response.json(
            { error: 'invalid_grant', error_description: 'never expose details' },
            { status: 400 }
          );
        const code = input.get('code');
        return Response.json({
          access_token: input.has('refresh_token') ? 'fixture-refreshed' : 'fixture-access',
          ...(code ? { refresh_token: 'fixture-refresh-secret' } : {}),
          expires_in: code === 'short' ? 1 : 3600,
          scope: code === 'wide' ? scope + ' https://www.googleapis.com/auth/analytics' : scope,
        });
      }
      if (url.origin === 'https://analyticsadmin.googleapis.com') {
        calls.admin.push(url);
        if (url.pathname === '/v1beta/accountSummaries') {
          const second = url.searchParams.has('pageToken');
          return Response.json({
            accountSummaries: [
              {
                displayName: 'Compte de recette',
                propertySummaries: [
                  {
                    property: second ? 'properties/456' : 'properties/123',
                    displayName: second ? 'Deux' : 'Un',
                  },
                ],
              },
            ],
            ...(second ? {} : { nextPageToken: 'next-page' }),
          });
        }
        if (
          url.pathname === '/v1beta/properties/123' ||
          url.pathname === '/v1beta/properties/456'
        ) {
          return Response.json({
            name: url.pathname.replace('/v1beta/', ''),
            displayName: 'Propriété de recette',
          });
        }
        return Response.json({ error: { message: 'never expose Google errors' } }, { status: 403 });
      }
      if (url.origin === 'https://analyticsdata.googleapis.com') {
        const input = await request.json();
        calls.reports.push({
          input,
          path: url.pathname,
          auth: request.headers.get('Authorization'),
        });
        if (quota)
          return Response.json(
            { error: { message: 'never expose Google errors' } },
            {
              status: 429,
              headers: { 'Retry-After': '75' },
            }
          );
        if (revoked || denyReports) return Response.json({}, { status: 401 });
        return Response.json({
          reports: googleReports ?? [
            { rows: [row([8, 10, 27, 7, 0.7, 123, 2])], metadata: { timeZone: 'Europe/Paris' } },
            { rows: [row([10, 27], '20260301')], metadata: { subjectToThresholding: true } },
            {
              rows: [row([6], 'Organic Search'), row([3], 'Direct'), row([1], 'discard free text')],
            },
            { rows: [row([4], 'desktop'), row([6], 'mobile')] },
          ],
        });
      }
      throw new Error('Unexpected outbound call');
    },
  });
  t.after(() => miniflare.dispose());
  const db = await miniflare.getD1Database('DB');
  const files = (await readdir(migrations)).filter(file => file.endsWith('.sql')).sort();
  for (const file of files) {
    const source = await readFile(new URL(file, migrations), 'utf8');
    const parts = source
      .split('--> statement-breakpoint')
      .map(part => part.trim())
      .filter(Boolean);
    await db.batch(parts.map(part => db.prepare(part)));
  }
  const time = Math.floor(Date.now() / 1000);
  await db.batch([
    db.prepare(`INSERT INTO users (id, name, email) VALUES
      ('owner', 'Owner', 'owner@example.test'), ('coowner', 'Coowner', 'coowner@example.test'),
      ('member', 'Member', 'member@example.test'), ('outsider', 'Outsider', 'outsider@example.test')`),
    db.prepare(
      "INSERT INTO workspaces (id, name, slug) VALUES ('ws', 'Workspace', 'work'), ('external', 'External', 'external')"
    ),
    db.prepare(`INSERT INTO workspace_members (id, workspace_id, user_id, role) VALUES
      ('1', 'ws', 'owner', 'owner'), ('2', 'ws', 'coowner', 'owner'), ('3', 'ws', 'member', 'member'),
      ('4', 'external', 'outsider', 'owner')`),
    db.prepare(`INSERT INTO sites (id, user_id, workspace_id, name, domain) VALUES
      ('one', 'owner', 'ws', 'Project One', 'one.example.test'), ('two', 'owner', 'ws', 'Project Two', 'two.example.test'),
      ('three', 'outsider', 'external', 'External', 'three.example.test')`),
    ...['owner', 'coowner', 'member', 'outsider'].map(user =>
      db
        .prepare(
          `
      INSERT INTO sessions (id, token, user_id, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)
    `
        )
        .bind(user, `session-${user}`, user, time, time, time + 7200)
    ),
  ]);
  const signedCookie = user => {
    const token = `session-${user}`;
    const signature = createHmac('sha256', fakeSigningSecret).update(token).digest('base64');
    return '__Secure-better-auth.session_token=' + encodeURIComponent(`${token}.${signature}`);
  };
  const request = async (path, { user = 'owner', cookie, headers, method = 'GET', body } = {}) => {
    const options = new Headers(headers);
    if (user) options.set('Cookie', [signedCookie(user), cookie].filter(Boolean).join('; '));
    if (method !== 'GET' && !options.has('Origin')) options.set('Origin', dashboard);
    if (body) options.set('Content-Type', 'application/json');
    const url = path.startsWith('/') ? dashboard + path : `${dashboard}/api/ga4/sites/${path}`;
    return miniflare.dispatchFetch(url, {
      method,
      headers: options,
      body: body && JSON.stringify(body),
      redirect: 'manual',
    });
  };
  return {
    request,
    db,
    calls,
    rejectReports: () => {
      denyReports = true;
    },
    revoke: () => {
      revoked = true;
    },
    limit: () => {
      quota = true;
    },
    googleReports: reports => {
      googleReports = reports;
    },
    delayRefresh: blocker => {
      refreshBarrier = blocker;
    },
  };
}

async function start(request, site = 'one', user = 'owner') {
  const res = await request(`${site}/connect`, { user, method: 'POST' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Cache-Control'), /no-store/);
  const authorization = new URL((await res.json()).authorizationUrl);
  const state = authorization.searchParams.get('state');
  const setCookie = res.headers.getSetCookie().find(value => value.startsWith('__Host-traks-ga4-'));
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Lax/i);
  return { authorization, state, cookie: setCookie.split(';')[0] };
}

const returned = (s, code = 'oauth-test') =>
  callback + '?' + new URLSearchParams({ state: s.state, code });
const report = (site = 'one', from = '2026-03-01', to = '2026-03-03') =>
  `${site}/report?from=${from}&to=${to}`;
const choose = (request, site = 'one', propertyId = '123') =>
  request(`${site}/property`, { method: 'PUT', body: { propertyId } });

test('GA4 flag, session/role isolation, OAuth state and explicit per-site association', async t => {
  const { request, db, calls } = await setup(t);
  assert.deepEqual(
    await (await request('one/status', { headers: { 'x-test-disabled': '1' } })).json(),
    { enabled: false }
  );
  assert.equal(
    (await request('one/connect', { method: 'POST', headers: { 'x-test-disabled': '1' } })).status,
    404
  );
  assert.equal((await request('one/status', { user: null })).status, 401);
  assert.equal(
    (await request('one/status', { headers: { Authorization: 'Bearer traks_pat_test' } })).status,
    403
  );
  assert.equal((await request('one/connect', { user: 'member', method: 'POST' })).status, 403);
  assert.equal((await request('one/status', { user: 'outsider' })).status, 404);
  assert.equal(
    (
      await request('one/connect', {
        method: 'POST',
        headers: { Origin: 'https://another.example.test' },
      })
    ).status,
    403
  );

  const first = await start(request);
  const parameters = first.authorization.searchParams;
  assert.equal(first.authorization.origin, 'https://accounts.google.com');
  assert.equal(parameters.get('scope'), scope);
  assert.equal(parameters.get('access_type'), 'offline');
  assert.equal(parameters.get('code_challenge_method'), 'S256');
  const verifier = first.cookie.split('=')[1];
  assert.equal(
    parameters.get('code_challenge'),
    createHash('sha256').update(verifier).digest('base64url')
  );
  assert.doesNotMatch(
    JSON.stringify(await db.prepare('SELECT * FROM ga4_attempts').first()),
    new RegExp(first.state + '|' + verifier)
  );

  assert.equal((await request(returned(first))).status, 400);
  assert.equal(
    (await request(returned(first), { cookie: first.cookie, user: 'coowner' })).status,
    400
  );
  assert.equal(calls.tokens.length, 0);
  const denied = await request(
    callback + '?' + new URLSearchParams({ state: first.state, error: 'access_denied' }),
    { cookie: first.cookie }
  );
  assert.equal(denied.headers.get('Location'), '/portal/site/one?ga4=denied');
  assert.equal((await request(returned(first), { cookie: first.cookie })).status, 400);

  const wide = await start(request);
  const failed = await request(returned(wide, 'wide'), { cookie: wide.cookie });
  assert.equal(failed.headers.get('Location'), '/portal/site/one?ga4=error');
  assert.equal(await db.prepare('SELECT * FROM ga4_connections').first(), null);
  const short = await start(request);
  const good = await request(returned(short, 'short'), { cookie: short.cookie });
  assert.equal(good.status, 303);
  assert.equal(good.headers.get('Location'), '/portal/site/one?ga4=select');
  assert.equal(good.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(calls.tokens.at(-1).get('code_verifier'), short.cookie.split('=')[1]);
  assert.match(good.headers.get('Set-Cookie'), /Max-Age=0/i);
  const stored = await db.prepare('SELECT * FROM ga4_connections').first();
  assert.match(stored.ciphertext, /^v1\./);
  assert.doesNotMatch(JSON.stringify(stored), /fixture-(refresh|access)|oauth-secret/);
  assert.equal(stored.property_id, null);
  assert.equal((await request(report())).status, 409);
  assert.equal((await (await request('one/status')).json()).state, 'select-property');
  assert.equal(
    (await (await request('one/status', { user: 'coowner' })).json()).state,
    'another-owner'
  );
  assert.equal((await request('one/properties', { user: 'coowner' })).status, 403);
  assert.equal((await (await request('two/status')).json()).state, 'disconnected');
  const firstPage = await (await request('one/properties')).json();
  assert.equal(calls.tokens.at(-1).get('grant_type'), 'refresh_token');
  assert.deepEqual(firstPage, {
    properties: [{ name: 'Un', id: '123', account: 'Compte de recette' }],
    nextPage: 'next-page',
  });
  assert.equal(
    (await (await request('one/properties?page=next-page')).json()).properties[0].id,
    '456'
  );
  for (const id of ['other-path', '789']) {
    const response = await choose(request, 'one', id);
    assert.ok([400, 403].includes(response.status));
    assert.doesNotMatch(await response.text(), /never expose/);
  }
  assert.equal((await choose(request)).status, 200);
  assert.equal((await (await request('one/status')).json()).propertyId, '123');
  assert.equal((await request(report('two'))).status, 409);
});

test('GA4 reports constrain Google to a hostname, keep cached figures private and back off on quota', async t => {
  const { request, calls, limit, db } = await setup(t);
  const one = await start(request);
  assert.equal((await request(returned(one), { cookie: one.cookie })).status, 303);
  assert.equal((await choose(request)).status, 200);
  const response = await request(report());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  const data = await response.json();
  assert.equal(data.source, 'ga4');
  assert.equal(data.timeZone, 'Europe/Paris');
  assert.equal(data.totals.engagementRate, 0.7);
  assert.equal(data.limitedByGoogle, true);
  assert.equal(data.daily[0].date, '2026-03-01');
  assert.doesNotMatch(JSON.stringify(data), /discard free text|fixture-access/);
  const [query] = calls.reports;
  assert.equal(query.input.requests.length, 4);
  for (const request of query.input.requests) {
    assert.equal(request.dimensionFilter.filter.stringFilter.matchType, 'EXACT');
    assert.equal(request.dimensionFilter.filter.fieldName, 'hostName');
    assert.equal(request.dimensionFilter.filter.stringFilter.value, 'one.example.test');
    assert.equal(request.dimensionFilter.filter.stringFilter.caseSensitive, false);
    assert.deepEqual(request.dateRanges, [{ startDate: '2026-03-01', endDate: '2026-03-03' }]);
    assert.doesNotMatch(JSON.stringify(request), /pageLocation|pagePath|pageReferrer|eventName/);
  }
  assert.equal((await request(report())).status, 200);
  assert.equal(calls.reports.length, 1);
  assert.equal((await request(report(), { user: 'member' })).status, 403);
  assert.equal((await request(report(), { user: 'coowner' })).status, 403);
  assert.equal((await request(report('one', '2026-02-31'))).status, 400);
  assert.equal((await request(report('one', '2020-03-01'))).status, 400);
  assert.equal((await request(report('one', '2026-04-01'))).status, 400);
  assert.equal(calls.reports.length, 1);

  const two = await start(request, 'two');
  assert.equal((await request(returned(two), { cookie: two.cookie })).status, 303);
  assert.equal((await choose(request, 'two')).status, 200);
  assert.equal((await request(report('two'))).status, 200);
  assert.equal(
    calls.reports[1].input.requests[0].dimensionFilter.filter.stringFilter.value,
    'two.example.test'
  );

  limit();
  const next = report('one', '2026-03-02');
  const quota = await request(next);
  assert.equal(quota.status, 429);
  assert.equal(quota.headers.get('Retry-After'), '75');
  assert.doesNotMatch(await quota.text(), /never expose/);
  assert.equal((await request(next)).status, 429);
  assert.equal(calls.reports.length, 3);

  const native = await db
    .prepare('SELECT measurement_revision FROM sites WHERE id = ?')
    .bind('one')
    .first();
  assert.equal((await request('one/connection', { method: 'DELETE' })).status, 200);
  assert.equal((await request(report())).status, 409);
  assert.equal((await request(report('two'))).status, 200);
  assert.deepEqual(
    await db.prepare('SELECT measurement_revision FROM sites WHERE id = ?').bind('one').first(),
    native
  );
});

test('GA4 expires attempts, rejects copied ciphertext and clears revoked Google credentials', async t => {
  const { request, calls, db, revoke } = await setup(t);
  const expired = await start(request);
  await db.prepare('UPDATE ga4_attempts SET expires_at = 0').run();
  assert.equal((await request(returned(expired), { cookie: expired.cookie })).status, 400);
  assert.equal(calls.tokens.length, 0);
  for (const site of ['one', 'two']) {
    const attempt = await start(request, site);
    assert.equal((await request(returned(attempt), { cookie: attempt.cookie })).status, 303);
    assert.equal((await choose(request, site)).status, 200);
  }
  await db
    .prepare(
      `UPDATE ga4_connections SET ciphertext = (
    SELECT ciphertext FROM ga4_connections WHERE site_id = 'one'
  ) WHERE site_id = 'two'`
    )
    .run();
  assert.equal((await request(report('two'))).status, 409);
  assert.equal((await (await request('two/status')).json()).state, 'reconnect');
  assert.equal(calls.reports.length, 0);
  revoke();
  const failed = await request(report());
  assert.equal(failed.status, 409);
  assert.match(await failed.text(), /expired or was revoked/);
  assert.equal(calls.tokens.at(-1).get('grant_type'), 'refresh_token');
  assert.equal((await (await request('one/status')).json()).state, 'reconnect');
  assert.equal(
    await db
      .prepare("SELECT ciphertext FROM ga4_connections WHERE site_id = 'one'")
      .first('ciphertext'),
    null
  );
});

test('GA4 does not restore a link disconnected during an in-flight refresh', async t => {
  const { request, db, calls, delayRefresh } = await setup(t);
  const attempt = await start(request);
  assert.equal((await request(returned(attempt, 'short'), { cookie: attempt.cookie })).status, 303);
  let release;
  const blocker = new Promise(resolve => {
    release = resolve;
  });
  delayRefresh(blocker);
  try {
    const inFlight = request('one/properties');
    for (let tries = 0; calls.tokens.length < 2 && tries < 200; tries++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(calls.tokens.length, 2);
    assert.equal((await request('one/properties')).status, 503);
    assert.equal(calls.tokens.length, 2);
    assert.equal((await request('one/connection', { method: 'DELETE' })).status, 200);
    release();
    assert.equal((await inFlight).status, 503);
    assert.equal(await db.prepare('SELECT * FROM ga4_connections').first(), null);
  } finally {
    release();
  }
});

test('GA4 tries a fresh token once when Google rejects access twice', async t => {
  const { request, calls, db, rejectReports } = await setup(t);
  const attempt = await start(request);
  assert.equal((await request(returned(attempt), { cookie: attempt.cookie })).status, 303);
  assert.equal((await choose(request)).status, 200);
  rejectReports();
  assert.equal((await request(report())).status, 409);
  assert.deepEqual(
    calls.reports.map(item => item.auth),
    ['Bearer fixture-access', 'Bearer fixture-refreshed']
  );
  assert.equal(calls.tokens.length, 2);
  assert.equal((await (await request('one/status')).json()).state, 'reconnect');
  assert.equal(
    await db
      .prepare("SELECT ciphertext FROM ga4_connections WHERE site_id = 'one'")
      .first('ciphertext'),
    null
  );
});

test('Traks comparison is opt-in, read-only and scoped to full days of one site and one host', async t => {
  const { request, db, calls } = await setup(t);
  const attempt = await start(request);
  assert.equal((await request(returned(attempt), { cookie: attempt.cookie })).status, 303);
  const headers = { 'x-test-compare': '1' };
  const day = offset => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10);
  const startDay = day(5);
  const endDay = day(3);
  const today = day(0);
  const path = (from = startDay, to = endDay, site = 'one') =>
    `${site}/traks-comparison?from=${from}&to=${to}`;
  const native = async (from, to, site) => {
    const response = await request(path(from, to, site), { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return await response.json();
  };
  assert.equal((await request(path(), { headers })).status, 409);
  assert.equal((await choose(request)).status, 200);
  assert.equal((await request(path())).status, 404);
  assert.equal((await (await request('one/status')).json()).comparisonAvailable, false);
  assert.equal((await (await request('one/status', { headers })).json()).comparisonAvailable, true);
  assert.equal((await request(path(), { headers, user: 'coowner' })).status, 403);
  assert.equal((await request(path(), { headers, user: 'outsider' })).status, 404);
  assert.equal((await request(path('2026-02-31'), { headers })).status, 400);
  assert.equal((await native()).unavailable, 'legacy');
  assert.equal((await native(today, today)).unavailable, 'open-days');
  const revision = (site, revision, mode, hosts, changedAt) =>
    db
      .prepare(
        `INSERT INTO measurement_revisions (site_id, revision, mode, rules, changed_at)
      VALUES (?, ?, ?, ?, ?)`
      )
      .bind(site, revision, mode, JSON.stringify({ hosts, pages: ['/'] }), changedAt);
  const views = (site, revision, date, path, views) =>
    db
      .prepare('INSERT INTO measurement_views VALUES (?, ?, ?, ?, ?)')
      .bind(site, revision, date, path, views);
  const browser = (date, id) =>
    db.prepare("INSERT INTO measurement_browsers VALUES ('one', 2, ?, ?)").bind(date, id);
  const session = (date, id, start) =>
    db
      .prepare(
        `INSERT INTO measurement_sessions (site_id, revision, browser, started_at, day,
      last_activity, entrance, source, device, family, pageviews, is_returning)
      VALUES ('one', 2, ?, ?, ?, ?, '/', 'direct', 'mobile', 'Safari', 1, 0)`
      )
      .bind(id, start, date, start);
  const singleHost = ['one.example.test'];
  await db.batch([
    revision('one', 1, 'private', singleHost, Date.parse(day(45))),
    revision('one', 2, 'cookie', singleHost, Date.parse(startDay)),
    revision('one', 3, 'cookie', [...singleHost, 'alias.example.test'], Date.parse(day(2)) + 1000),
    revision('two', 1, 'private', ['two.example.test'], Date.parse(day(45))),
    views('one', 1, day(7), '/', 7),
    views('one', 1, startDay, '/', 900),
    views('one', 2, startDay, '/', 20),
    views('one', 2, startDay, '/404', 3),
    views('one', 2, endDay, '/404', 1),
    views('one', 3, day(1), '/', 500),
    views('two', 1, startDay, '/', 1000),
    browser(startDay, 'b1'),
    browser(endDay, 'b1'),
    browser(startDay, 'b2'),
    session(startDay, 'b1', 123),
    session(startDay, 'b2', 123),
  ]);
  assert.equal((await native(day(46), day(44))).unavailable, 'revision-boundary');
  assert.equal((await native(day(6), startDay)).unavailable, 'revision-boundary');
  assert.equal((await native(endDay, day(2))).unavailable, 'revision-boundary');
  assert.equal((await native(day(1), day(1))).unavailable, 'multiple-hosts');
  assert.equal((await native(day(10), day(8))).unavailable, 'no-traffic');
  const privateReport = await native(day(7), day(6));
  assert.equal(privateReport.views, 7);
  assert.deepEqual(privateReport.audience, { unavailable: 'private' });
  assert.equal((await native(endDay, endDay)).audience.sessions, null);
  const result = await native();
  assert.deepEqual(result, {
    source: 'traks',
    from: startDay,
    to: endDay,
    hostname: 'one.example.test',
    timeZone: 'UTC',
    views: 20,
    daily: [
      { date: startDay, views: 20 },
      { date: endDay, views: 0 },
    ],
    audience: { sessions: 2, browsers: 2 },
  });
  assert.equal(calls.reports.length, 0, 'Traks figures never call Google');
  await request(report());
  assert.equal(calls.reports.length, 1);
  assert.deepEqual(await native(), result, 'Reading GA4 cannot change Traks figures');
  assert.equal((await db.prepare('SELECT count(*) AS n FROM measurement_views').first()).n, 7);
  await db.prepare("DELETE FROM measurement_browsers WHERE site_id = 'one'").run();
  assert.deepEqual((await native()).audience, { unavailable: 'no-consent-data' });
  await db.batch([
    db.prepare(
      "UPDATE measurement_revisions SET mode = 'cookie' WHERE site_id = 'one' AND revision = 1"
    ),
    views('one', 1, day(40), '/', 9),
  ]);
  assert.deepEqual((await native(day(40), day(39))).audience, { unavailable: 'retention' });
});

test('report keeps empty Google totals and missing daily rows distinct from reported zero', async t => {
  const { request, googleReports } = await setup(t);
  const attempt = await start(request);
  assert.equal((await request(returned(attempt), { cookie: attempt.cookie })).status, 303);
  assert.equal((await choose(request)).status, 200);
  googleReports([
    { metadata: { timeZone: 'Etc/UTC', subjectToThresholding: true } },
    {
      rows: [row([0, 0], '20260302'), row([1, 4], '20260228')],
      metadata: { timeZone: 'Etc/UTC', dataTruncationReasons: ['fixture'] },
    },
    {},
    {},
  ]);
  const result = await (await request(report())).json();
  assert.equal(result.totals, null);
  assert.deepEqual(result.daily, [{ date: '2026-03-02', views: 0, sessions: 0 }]);
  assert.deepEqual(result.quality, {
    totals: { timeZone: 'Etc/UTC', thresholded: true, incomplete: false },
    daily: { timeZone: 'Etc/UTC', thresholded: false, incomplete: true },
  });
});

const model = build({
  entryPoints: ['apps/platform/web/src/lib/ga4-comparison.ts'],
  bundle: true,
  format: 'esm',
  write: false,
}).then(
  ({ outputFiles }) =>
    import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'))
);

test('comparison pairs only identical UTC dates, retains distinct counts, and uses no audience delta', async () => {
  const { ga4Comparison } = await model;
  const scope = { hostname: 'one.example.test', from: '2026-03-01', to: '2026-03-03' };
  const traks = {
    ...scope,
    views: 20,
    daily: [
      { date: scope.from, views: 20 },
      { date: scope.to, views: 0 },
    ],
    audience: { sessions: 8, browsers: 5 },
  };
  const full = { timeZone: 'Etc/UTC', thresholded: false, incomplete: false };
  const google = {
    ...scope,
    totals: { screenPageViews: 30, sessions: 10, activeUsers: 7 },
    daily: [
      { date: scope.from, views: 24 },
      { date: '2026-03-02', views: 4 },
      { date: scope.to, views: 2 },
    ],
    quality: { totals: full, daily: full },
  };
  const result = ga4Comparison(scope, traks, google);
  assert.deepEqual(result.rows, [
    { metric: 'views', traks: 20, ga4: 30, difference: { count: 10, relative: 0.5 } },
    { metric: 'sessions', traks: 8, ga4: 10, difference: { count: 2, relative: 0.25 } },
    { metric: 'audience', traks: 5, ga4: 7, difference: null },
  ]);
  assert.deepEqual(
    result.days.map(({ traks, ga4, difference }) => [traks, ga4, difference]),
    [
      [20, 24, { count: 4, relative: 0.2 }],
      [null, 4, null],
      [0, 2, { count: 2, relative: null }],
    ]
  );
  assert.equal(
    ga4Comparison(scope, traks, { ...google, hostname: 'not-the-same.example.test' }).google,
    undefined
  );
  assert.equal(ga4Comparison(scope, traks, { ...google, to: scope.from }).google, undefined);
  assert.equal(ga4Comparison(scope, { ...traks, from: scope.to }, google).traks, undefined);
  const paris = { ...full, timeZone: 'Europe/Paris' };
  const unaligned = ga4Comparison(scope, traks, {
    ...google,
    quality: { totals: paris, daily: paris },
  });
  assert.equal(unaligned.rows[0].ga4, 30);
  assert.ok(unaligned.rows.every(row => row.difference === null));
  assert.deepEqual(unaligned.days, []);
  const unknownDaily = ga4Comparison(scope, traks, {
    ...google,
    quality: { totals: full, daily: { ...full, timeZone: null } },
  });
  assert.equal(unknownDaily.rows[0].difference.count, 10);
  assert.deepEqual(unknownDaily.days, []);
  const thresholded = { ...full, thresholded: true };
  const partial = ga4Comparison(scope, traks, {
    ...google,
    totals: null,
    daily: [google.daily[0]],
    quality: { totals: thresholded, daily: thresholded },
  });
  assert.equal(partial.rows[0].ga4, null);
  assert.equal(partial.dailyLimited, true);
  assert.ok(partial.days.every(row => row.difference === null));
  assert.equal(partial.days[2].ga4, null);
  const privateResult = ga4Comparison(
    scope,
    { ...traks, audience: { unavailable: 'private' } },
    google
  );
  assert.equal(privateResult.rows[1].traks, null);
  assert.equal(privateResult.rows[1].difference, null);
});
