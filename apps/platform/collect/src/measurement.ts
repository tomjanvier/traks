import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import {
  measurementEventSchema,
  NOT_FOUND_PAGE,
  type MeasurementMode,
  type MeasurementRules,
} from '@traks/shared';
import { MEASUREMENT_SCRIPT, MEASUREMENT_SCRIPT_WITH_CONSENT } from './lib/measurement-script';
import {
  activeMeasurement,
  sessionActivity,
  sessionConversion,
  sessionPageView,
  type SessionScope,
} from './lib/measurement-session';

type Env = {
  Bindings: {
    DB: D1Database;
    RATE_LIMIT: { limit: (opts: { key: string }) => Promise<{ success: boolean }> };
    VISITOR_HASH_SECRET: string;
  };
};
type MeasurementContext = Context<Env>;

interface Scope {
  site: string;
  revision: number;
}
interface ActiveMeasurement {
  site_id: string;
  mode: MeasurementMode;
  rules: string;
}

const scopeSchema = z
  .object({
    site: z.string().regex(/^pb_live_[a-z0-9]{1,64}$/),
    revision: z.number().int().positive().max(2_000_000_001),
  })
  .strict();

const app = new Hono<Env>();
app.get('/measure-v1.js', c =>
  c.text(MEASUREMENT_SCRIPT, 200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=3600',
  })
);
app.get('/measure-consent-v1.js', c =>
  c.text(MEASUREMENT_SCRIPT_WITH_CONSENT, 200, {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'public, max-age=3600',
  })
);
app.use('/api/measure/v1/*', bodyLimit({ maxSize: 1024 }));
app.use('/api/measure/v1', bodyLimit({ maxSize: 1024 }));

const ignoreTracking = (c: MeasurementContext): boolean =>
  c.req.header('sec-gpc') === '1' || c.req.header('dnt') === '1';

function allowedHost(c: MeasurementContext): string | undefined {
  const origin = c.req.header('origin');
  if (!origin) return;
  try {
    const url = new URL(origin);
    if (url.protocol === 'https:' && url.origin === origin && !url.port) return url.hostname;
  } catch {
    return;
  }
}

async function matchScope(c: MeasurementContext, scope: Scope, mode: MeasurementMode) {
  const host = allowedHost(c);
  if (!host) return { error: 'Origin not permitted', status: 403 } as const;
  const { success } = await c.env.RATE_LIMIT.limit({ key: scope.site });
  if (!success) return { error: 'Rate limited', status: 429 } as const;
  const row = await c.env.DB.prepare(
    `
    SELECT sites.id AS site_id, revisions.mode, revisions.rules
    FROM api_keys
    JOIN sites ON sites.id = api_keys.site_id
    JOIN measurement_revisions AS revisions ON revisions.site_id = sites.id
      AND revisions.revision = sites.measurement_revision
    WHERE api_keys.key = ? AND api_keys.revoked_at IS NULL AND revisions.revision = ?
  `
  )
    .bind(scope.site, scope.revision)
    .first<ActiveMeasurement>();
  if (!row || row.mode !== mode)
    return { error: 'Inactive measurement configuration', status: 409 } as const;
  const rules = JSON.parse(row.rules) as MeasurementRules;
  if (!rules.hosts.includes(host)) return { error: 'Origin not permitted', status: 403 } as const;
  return { siteId: row.site_id, rules } as const;
}

app.post('/api/measure/v1/authorize', async c => {
  if (ignoreTracking(c)) return c.body(null, 403);
  const { success, data } = scopeSchema.safeParse(await c.req.json().catch(() => null));
  if (!success) return c.json({ error: 'Invalid configuration' }, 400);
  if (!c.env.VISITOR_HASH_SECRET) return c.json({ error: 'Measurement unavailable' }, 503);
  const scope = await matchScope(c, data, 'cookie');
  if ('error' in scope) return c.json({ error: scope.error }, scope.status);
  return c.body(null, 204, { 'Cache-Control': 'no-store' });
});

async function hashBrowser(
  secret: string,
  siteId: string,
  revision: number,
  token: string
): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`measurement-v1:${siteId}:${revision}:${token}`)
  );
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

app.post('/api/measure/v1', async c => {
  if (ignoreTracking(c)) return c.body(null, 403);
  const { success, data } = measurementEventSchema.safeParse(await c.req.json().catch(() => null));
  if (!success) return c.json({ error: 'Invalid measurement' }, 400);
  const scope = await matchScope(c, data, data.mode);
  if ('error' in scope) return c.json({ error: scope.error }, scope.status);
  const path = data.page === -1 ? NOT_FOUND_PAGE : scope.rules.pages[data.page];
  if (!path) return c.json({ error: 'Page not permitted' }, 400);

  // The key and revision are checked again by every write. A switch
  // or key revocation can race with event parsing or hashing.
  let session: SessionScope | undefined;
  if ('browser' in data) {
    if (!c.env.VISITOR_HASH_SECRET) return c.json({ error: 'Measurement unavailable' }, 503);
    session = {
      siteId: scope.siteId,
      revision: data.revision,
      key: data.site,
      browser: await hashBrowser(
        c.env.VISITOR_HASH_SECRET,
        scope.siteId,
        data.revision,
        data.browser
      ),
    };
    if (data.kind === 'activity') {
      await sessionActivity(c.env.DB, session).run();
      return c.body(null, 204);
    }
    if (data.kind === 'conversion') {
      if (!scope.rules.conversions?.includes(data.event))
        return c.json({ error: 'Conversion not permitted' }, 400);
      await c.env.DB.batch(sessionConversion(c.env.DB, session, data.event));
      return c.body(null, 204);
    }
  }

  const day = new Date().toISOString().slice(0, 10);
  const writes = [
    c.env.DB.prepare(
      `
    INSERT INTO measurement_views (site_id, revision, day, page, views)
    SELECT ?, ?, ?, ?, 1 WHERE ${activeMeasurement}
    ON CONFLICT (site_id, revision, day, page) DO UPDATE SET views = views + 1
  `
    ).bind(scope.siteId, data.revision, day, path, scope.siteId, data.revision, data.site),
  ];
  if (session && 'browser' in data) {
    writes.push(
      c.env.DB.prepare(
        `
      INSERT INTO measurement_browsers (site_id, revision, day, browser)
      SELECT ?, ?, ?, ? WHERE ${activeMeasurement}
      ON CONFLICT DO NOTHING
    `
      ).bind(
        scope.siteId,
        data.revision,
        day,
        session.browser,
        scope.siteId,
        data.revision,
        data.site
      ),
      sessionPageView(
        c.env.DB,
        session,
        day,
        path,
        data.source ?? 'direct',
        (c.req.header('user-agent') || '').slice(0, 512)
      )
    );
  }
  const [persisted] = await c.env.DB.batch(writes);
  if (!persisted.meta.changes) return c.json({ error: 'Inactive measurement configuration' }, 409);
  return c.body(null, 204);
});

export const measurementRoute = app;
