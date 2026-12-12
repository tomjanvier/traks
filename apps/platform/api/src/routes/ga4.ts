import type { Context } from 'hono';
import { Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { and, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import type { Ga4Report, Ga4Status } from '@traks/shared';
import { ga4Attempts, ga4Connections } from '../db/schema';
import {
  GA4_STATE_SECONDS,
  Ga4Error,
  ga4Config,
  ga4ConsentUrl,
  ga4Hash,
  ga4Random,
  ga4TokenRequest,
  sealGa4Tokens,
} from '../lib/ga4-oauth';
import {
  ga4DateRange,
  ga4Properties,
  ga4Property,
  ga4PropertyId,
  ga4Report,
} from '../lib/ga4-reports';
import { ga4Connection, setGa4Property, withGa4Access } from '../lib/ga4-store';
import { readTraksComparison } from '../lib/traks-comparison';
import { getSiteAccess } from '../lib/workspaces';
import { requireAuth, sessionOnly } from '../middleware/auth';
import type { Bindings, Variables } from '../types';

type Environment = { Bindings: Bindings; Variables: Variables };
const app = new Hono<Environment>();
const tokenPattern = /^[\w-]{43}$/;
const siteIdPattern = /^[\w-]{1,128}$/;
const pickProperty = z.object({ propertyId: z.string().regex(ga4PropertyId) }).strict();

function localSite(siteId: string, result: 'select' | 'denied' | 'error') {
  return `/portal/site/${encodeURIComponent(siteId)}?ga4=${result}`;
}

function cookieOptions(url: URL) {
  return { path: '/', httpOnly: true, secure: url.protocol === 'https:', sameSite: 'Lax' } as const;
}

function cookieName(url: URL, state: string) {
  return (url.protocol === 'https:' ? '__Host-' : '') + 'traks-ga4-' + state;
}

async function rateLimit(env: Bindings, siteId: string, lane: 'connect' | 'read') {
  const result = await env.AUTH_LIMIT?.limit({ key: `ga4:${lane}:${siteId}` });
  if (result && !result.success)
    throw new Ga4Error(429, 'Too many Google Analytics requests. Try again in a minute.', 60);
}

type CachedReport = { report: Ga4Report; until: number };
const reports = new Map<string, CachedReport>();
const cooldowns = new Map<string, { until: number; status: 429 | 503 }>();

function remember<K, V>(cache: Map<K, V>, key: K, value: V) {
  if (cache.size >= 128 && !cache.has(key)) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
}

function forget(grantId: string) {
  for (const key of reports.keys()) if (key.startsWith(grantId + ':')) reports.delete(key);
  cooldowns.delete(grantId);
}

app.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store');
  c.header('Referrer-Policy', 'no-referrer');
  await next();
});

app.onError((error, c) => {
  if (error instanceof Ga4Error) {
    if (error.retryAfter) c.header('Retry-After', String(error.retryAfter));
    return c.json({ error: error.message, retryAfter: error.retryAfter }, error.status);
  }
  // SQL and provider errors can include credential material. Keep them out of app logs.
  return c.json({ error: 'Google Analytics could not complete this request.' }, 500);
});

app.use('*', sessionOnly, requireAuth);

type SiteEnvironment = {
  Bindings: Bindings;
  Variables: Variables & {
    ga4: NonNullable<ReturnType<typeof ga4Config>>;
    target: { siteId: string; workspaceId: string; userId: string; domain: string };
  };
};
type SiteContext = Context<SiteEnvironment>;
const forSite = new Hono<SiteEnvironment>();

forSite.use('/:id/*', async (c, next) => {
  const config = ga4Config(c.env);
  if (!config) {
    if (c.req.method === 'GET' && c.req.path.endsWith('/status')) return c.json({ enabled: false });
    return c.json({ error: 'Google Analytics is disabled.' }, 404);
  }
  if (new URL(c.req.url).origin !== config.redirect.origin)
    return c.json({ error: 'Not found' }, 404);
  if (c.req.method !== 'GET' && c.req.header('Origin') !== config.redirect.origin) {
    return c.json({ error: 'Open this setting from the TomStats dashboard.' }, 403);
  }
  const siteId = c.req.param('id');
  const userId = c.get('userId')!;
  if (!siteIdPattern.test(siteId)) return c.json({ error: 'Not found' }, 404);
  const access = await getSiteAccess(c.get('db')!, userId, siteId);
  if (!access) return c.json({ error: 'Not found' }, 404);
  if (access.role !== 'owner' || !access.site.workspaceId) {
    if (c.req.method === 'GET' && c.req.path.endsWith('/status')) return c.json({ enabled: false });
    return c.json({ error: 'Only workspace owners can use this integration.' }, 403);
  }
  c.set('ga4', config);
  c.set('target', {
    siteId,
    userId,
    workspaceId: access.site.workspaceId,
    domain: access.site.domain,
  });
  await next();
});

async function current(c: SiteContext) {
  const target = c.get('target');
  const row = await ga4Connection(c.get('db')!, target.siteId);
  if (row && (row.workspaceId !== target.workspaceId || row.userId !== target.userId)) {
    throw new Ga4Error(403, 'Only the owner who connected Google can view these reports.');
  }
  return row;
}

async function connected(c: SiteContext) {
  const row = await current(c);
  if (!row?.ciphertext) throw new Ga4Error(409, 'Connect or reconnect Google Analytics first.');
  return row;
}

const siteRoutes = forSite
  .get('/:id/status', async c => {
    const target = c.get('target');
    const row = await ga4Connection(c.get('db')!, target.siteId);
    let status: Ga4Status;
    if (!row) status = { enabled: true, state: 'disconnected' };
    else if (row.workspaceId !== target.workspaceId || row.userId !== target.userId) {
      status = { enabled: true, state: 'another-owner' };
    } else if (!row.ciphertext) status = { enabled: true, state: 'reconnect' };
    else if (!row.propertyId || !row.propertyName || !row.linkedAt) {
      status = { enabled: true, state: 'select-property' };
    } else {
      status = {
        enabled: true,
        state: 'linked',
        propertyId: row.propertyId,
        propertyName: row.propertyName,
        linkedAt: row.linkedAt,
        comparisonAvailable: c.env.GA4_COMPARE_ENABLED === 'true',
      };
    }
    return c.json(status);
  })
  .post('/:id/connect', async c => {
    const config = c.get('ga4');
    const { siteId, userId, workspaceId } = c.get('target');
    await current(c);
    await rateLimit(c.env, siteId, 'connect');
    const state = ga4Random();
    const verifier = ga4Random();
    const [stateHash, verifierHash] = await Promise.all([ga4Hash(state), ga4Hash(verifier)]);
    const attempt = {
      siteId,
      userId,
      workspaceId,
      stateHash,
      verifierHash,
      expiresAt: Date.now() + GA4_STATE_SECONDS * 1000,
      claimed: 0,
    };
    await c
      .get('db')!
      .insert(ga4Attempts)
      .values(attempt)
      .onConflictDoUpdate({ target: ga4Attempts.siteId, set: attempt });
    setCookie(c, cookieName(config.redirect, state), verifier, {
      ...cookieOptions(config.redirect),
      maxAge: GA4_STATE_SECONDS,
    });
    return c.json({ authorizationUrl: ga4ConsentUrl(config, state, verifierHash) });
  })
  .get('/:id/properties', async c => {
    const row = await connected(c);
    const page = c.req.query('page');
    if (page !== undefined && (!page || page.length > 1024))
      return c.json({ error: 'Invalid page token.' }, 400);
    await rateLimit(c.env, row.siteId, 'read');
    return c.json(
      await withGa4Access(c.get('db')!, c.get('ga4'), row, token => ga4Properties(token, page))
    );
  })
  .put('/:id/property', async c => {
    const input = pickProperty.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'Choose a GA4 property.' }, 400);
    const row = await connected(c);
    const db = c.get('db')!;
    await rateLimit(c.env, row.siteId, 'read');
    const id = input.data.propertyId;
    const name = await withGa4Access(db, c.get('ga4'), row, token => ga4Property(token, id));
    await setGa4Property(db, row, id, name);
    forget(row.grantId);
    return c.json({ ok: true });
  })
  .delete('/:id/connection', async c => {
    const { siteId } = c.get('target');
    const db = c.get('db')!;
    const [, removed] = await db.batch([
      db.delete(ga4Attempts).where(eq(ga4Attempts.siteId, siteId)),
      db
        .delete(ga4Connections)
        .where(eq(ga4Connections.siteId, siteId))
        .returning({ grantId: ga4Connections.grantId }),
    ]);
    if (removed[0]) forget(removed[0].grantId);
    return c.json({ ok: true });
  })
  .get('/:id/traks-comparison', async c => {
    if (c.env.GA4_COMPARE_ENABLED !== 'true')
      return c.json({ error: 'Comparison is disabled.' }, 404);
    const range = ga4DateRange(c.req.query('from') ?? '', c.req.query('to') ?? '');
    const row = await connected(c);
    if (!row.propertyId || !row.selectionId)
      return c.json({ error: 'Choose a GA4 property first.' }, 409);
    const { siteId, domain } = c.get('target');
    await rateLimit(c.env, siteId, 'read');
    return c.json(
      await readTraksComparison(c.get('db')!, siteId, domain, range.startDate, range.endDate)
    );
  })
  .get('/:id/report', async c => {
    const range = ga4DateRange(c.req.query('from') ?? '', c.req.query('to') ?? '');
    const row = await connected(c);
    const { domain } = c.get('target');
    if (!row.propertyId || !row.selectionId || !ga4PropertyId.test(row.propertyId)) {
      return c.json({ error: 'Choose a GA4 property first.' }, 409);
    }
    const key = JSON.stringify([row.selectionId, domain, range.startDate, range.endDate]);
    const cacheKey = row.grantId + ':' + key;
    const cached = reports.get(cacheKey);
    if (cached && cached.until > Date.now()) return c.json(cached.report);
    const cooldown = cooldowns.get(row.grantId);
    if (cooldown && cooldown.until > Date.now()) {
      throw new Ga4Error(
        cooldown.status,
        'Google Analytics asked for a pause. Try again later.',
        Math.ceil((cooldown.until - Date.now()) / 1000)
      );
    }
    const db = c.get('db')!;
    await rateLimit(c.env, row.siteId, 'read');
    try {
      const report = await withGa4Access(db, c.get('ga4'), row, token =>
        ga4Report(token, row.propertyId!, domain, range)
      );
      const latest = await connected(c);
      if (latest.grantId !== row.grantId || latest.selectionId !== row.selectionId) {
        throw new Ga4Error(409, 'The linked property has changed. Open the report again.');
      }
      remember(reports, cacheKey, { report, until: Date.now() + 120_000 });
      return c.json(report);
    } catch (error) {
      if (
        error instanceof Ga4Error &&
        error.retryAfter &&
        (error.status === 429 || error.status === 503)
      ) {
        remember(cooldowns, row.grantId, {
          status: error.status,
          until: Date.now() + error.retryAfter * 1000,
        });
      }
      throw error;
    }
  });

export const ga4Route = app.route('/sites', siteRoutes).get('/callback', async c => {
  const config = ga4Config(c.env);
  if (!config || new URL(c.req.url).origin !== config.redirect.origin)
    return c.json({ error: 'Not found' }, 404);
  const state = c.req.query('state');
  if (!state || !tokenPattern.test(state))
    return c.json({ error: 'Restart Google connection in the site settings.' }, 400);
  const name = cookieName(config.redirect, state);
  const verifier = getCookie(c, name);
  if (!verifier || !tokenPattern.test(verifier))
    return c.json({ error: 'Restart Google connection in the same browser.' }, 400);
  deleteCookie(c, name, cookieOptions(config.redirect));

  const db = c.get('db')!;
  const [stateHash, verifierHash] = await Promise.all([ga4Hash(state), ga4Hash(verifier)]);
  const userId = c.get('userId')!;
  const match = and(
    eq(ga4Attempts.stateHash, stateHash),
    eq(ga4Attempts.verifierHash, verifierHash),
    eq(ga4Attempts.userId, userId)
  );
  const [attempt] = await db
    .update(ga4Attempts)
    .set({ claimed: 1 })
    .where(and(match, eq(ga4Attempts.claimed, 0), gt(ga4Attempts.expiresAt, Date.now())))
    .returning();
  if (!attempt)
    return c.json({ error: 'Google connection expired. Start again in the site settings.' }, 400);
  const { siteId, workspaceId } = attempt;
  try {
    const access = await getSiteAccess(db, userId, siteId);
    if (access?.role !== 'owner' || access.site.workspaceId !== workspaceId)
      return c.json({ error: 'Not found' }, 404);
    const code = c.req.query('code');
    if (c.req.query('error') === 'access_denied')
      return c.redirect(localSite(siteId, 'denied'), 303);
    if (!code || code.length > 2048) return c.redirect(localSite(siteId, 'error'), 303);
    const existing = await ga4Connection(db, siteId);
    if (existing && (existing.userId !== userId || existing.workspaceId !== workspaceId)) {
      return c.redirect(localSite(siteId, 'error'), 303);
    }
    const cred = { siteId, workspaceId, userId, grantId: crypto.randomUUID() };
    const tokens = await ga4TokenRequest(config, { code, verifier });
    const ciphertext = await sealGa4Tokens(config, cred, tokens);
    const latestAccess = await getSiteAccess(db, userId, siteId);
    if (latestAccess?.role !== 'owner' || latestAccess.site.workspaceId !== workspaceId)
      return c.json({ error: 'Not found' }, 404);
    // A disconnect or a newer consent attempt during the token exchange invalidates this write.
    const saved = await c.env.DB.prepare(
      `
      INSERT INTO ga4_connections (site_id, workspace_id, user_id, grant_id, ciphertext)
      SELECT site_id, workspace_id, user_id, ?, ? FROM ga4_attempts
      WHERE state_hash = ? AND claimed = 1 AND expires_at > ?
      ON CONFLICT(site_id) DO UPDATE SET
        grant_id = excluded.grant_id, ciphertext = excluded.ciphertext, refresh_lease_until = 0,
        property_id = NULL, property_name = NULL, selection_id = NULL, linked_at = NULL
      WHERE ga4_connections.user_id = excluded.user_id AND ga4_connections.workspace_id = excluded.workspace_id
    `
    )
      .bind(cred.grantId, ciphertext, stateHash, Date.now())
      .run();
    if (existing) forget(existing.grantId);
    return c.redirect(localSite(siteId, saved.meta.changes ? 'select' : 'error'), 303);
  } catch {
    return c.redirect(localSite(siteId, 'error'), 303);
  } finally {
    await db.delete(ga4Attempts).where(match);
  }
});
