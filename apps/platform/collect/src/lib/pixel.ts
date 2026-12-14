/**
 * Tracking pixel: a 1x1 transparent GIF served by `GET /api/pixel.gif`.
 *
 * The pixel records a pageview without JavaScript - HTML emails, plain
 * pages, or as the tracker's last-resort fallback when a blocker kills
 * fetch()/sendBeacon() (image requests are rarely filtered). The URL
 * carries the same identifier choices as the JSON endpoint: a site key
 * (`s=`) for the native tracker, or a bare domain (`d=`) for
 * Plausible-style integrations.
 *
 * Privacy mirrors the POST endpoint exactly: DNT/GPC headers produce the
 * GIF but no record, bots are filtered server-side, and the visitor id is
 * the same daily-rotating HMAC hash (or the opt-in token hash) - a pixel
 * hit is never more identifying than a JSON one.
 */

/** Minimal 1x1 transparent GIF (43 bytes). */
export const PIXEL_GIF = Uint8Array.from(
  atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),
  c => c.charCodeAt(0)
);

export const PIXEL_HEADERS = {
  'Content-Type': 'image/gif',
  // Every load is a distinct measurement; a cached pixel would silently
  // undercount. The GIF itself is tiny, so no-store is cheap.
  'Cache-Control': 'no-store, max-age=0',
  'Access-Control-Allow-Origin': '*',
} as const;

export interface PixelEvent {
  /** Native site key. */
  siteKey?: string;
  /** Plausible-style domain instead of a site key. */
  domain?: string;
  path: string;
  referrer: string;
  screenWidth: number;
  /** Consent marker / opt-in visitor token, same meaning as POST. */
  consented?: boolean;
  visitorToken?: string;
}

const clampPath = (value: string | null): string =>
  !value ? '/' : '/' + value.replace(/^\/+/, '').slice(0, 2048);

/**
 * Parse the pixel query string. Returns null when no usable identifier is
 * present; the caller then still serves the GIF (a broken tag must not
 * produce a broken image) but records nothing.
 */
export function parsePixel(query: URLSearchParams): PixelEvent | null {
  const siteKey = query.get('s')?.trim().slice(0, 64) || undefined;
  const domain = query.get('d')?.trim().toLowerCase().slice(0, 256) || undefined;
  if (!siteKey && !domain) return null;
  const width = Number(query.get('sw'));
  const token = query.get('vid')?.slice(0, 64) || undefined;
  return {
    siteKey,
    domain,
    path: clampPath(query.get('p')),
    referrer: query.get('r')?.slice(0, 2048) || '',
    screenWidth: Number.isFinite(width) && width > 0 && width <= 10000 ? Math.round(width) : 0,
    consented: query.get('cs') === '1',
    visitorToken: token && /^[A-Za-z0-9_-]{8,64}$/.test(token) ? token : undefined,
  };
}
