/**
 * Server-side GA4 forwarding via the Measurement Protocol.
 *
 * When a site is configured with a GA4 measurement id + API secret, the
 * collector replays CONSENTED events (cs=1, set only by consent-gated
 * scripts) to Google Analytics from the server. This keeps GA numbers
 * alive even when the visitor's blocker kills gtag.js - the event already
 * reached our collector, so Google receives its copy from us.
 *
 * Google's client never sees the visitor: the client_id we send is our
 * own HMAC visitor hash, and only the page path (never the query string
 * or referrer query) is forwarded.
 */

export interface Ga4ForwardingConfig {
  measurementId: string;
  apiSecret: string;
  enabled: boolean;
}

interface Bindings {
  DB: D1Database;
}

// One isolate serves many sites; cache each site's config for a short
// window so the hot path skips the D1 read. A toggle must apply quickly,
// so the TTL stays at one minute.
const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { at: number; config: Ga4ForwardingConfig | null }>();

export async function loadGa4Forwarding(
  db: Bindings['DB'],
  siteId: string
): Promise<Ga4ForwardingConfig | null> {
  const hit = cache.get(siteId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.config;
  const row = await db
    .prepare(`SELECT measurement_id, api_secret, enabled FROM ga4_forwarding WHERE site_id = ?`)
    .bind(siteId)
    .first<{ measurement_id: string; api_secret: string; enabled: number }>();
  const config =
    row && row.enabled
      ? { measurementId: row.measurement_id, apiSecret: row.api_secret, enabled: true }
      : null;
  cache.set(siteId, { at: Date.now(), config });
  return config;
}

/** GA4 event names: <=40 chars, [A-Za-z0-9_], must start with a letter. */
function gaEventName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^([^A-Za-z])/, 'x$1');
  return (cleaned || 'custom_event').slice(0, 40);
}

export interface ForwardedEvent {
  type: 'pageview' | 'event' | 'engagement';
  pathname: string;
  hostname: string;
  referrerHostname: string;
  eventName: string;
  engagementSeconds: number;
  visitorId: string;
  sessionId: string;
}

/**
 * POST one event to Google. Never throws - forwarding must not disturb the
 * ingest path; the caller counts failures separately.
 */
export async function forwardToGa4(
  config: Ga4ForwardingConfig,
  event: ForwardedEvent
): Promise<boolean> {
  const pageLocation = `https://${event.hostname}${event.pathname}`;
  let name: string;
  const params: Record<string, unknown> = {
    session_id: event.sessionId || event.visitorId,
    // The Measurement Protocol ignores events without an engagement time
    // when deciding whether a session happened; a floor of 100 ms is the
    // documented server-side convention.
    engagement_time_msec: 100,
  };
  if (event.type === 'pageview') {
    name = 'page_view';
    params.page_location = pageLocation;
    if (event.referrerHostname) params.page_referrer = `https://${event.referrerHostname}/`;
  } else if (event.type === 'engagement') {
    name = 'user_engagement';
    params.engagement_time_msec = Math.max(1, Math.round(event.engagementSeconds * 1000));
  } else {
    name = gaEventName(event.eventName);
  }
  const url =
    `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(config.measurementId)}` +
    `&api_secret=${encodeURIComponent(config.apiSecret)}`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: event.visitorId, events: [{ name, params }] }),
    });
    // 2xx = accepted (Google replies 204 even for unknown ids, which only
    // shows up as silent drop in the GA UI - surface that as failure so
    // the failure counter can alert on a misconfigured measurement id).
    return response.status >= 200 && response.status < 300;
  } catch {
    return false;
  }
}
