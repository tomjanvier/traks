import { CONSENT_BANNER } from './consent-banner';

// Compatibility for TomStats sites whose deployed wrapper posted to /api/event
// after opt-in. Regular legacy /t.js and the two measurement modes are separate.
//
// v2 additions:
// - After an explicit "Allow", the wrapper stores a random first-party token
//   in a cookie (tomstats-visitor-v1, same lifetime as the consent itself).
//   The token is sent as `vid` and hashed server-side into a visitor id that
//   is stable across days: return-visitor metrics become possible with NO
//   cookie set before consent and no fingerprinting. Refusing or withdrawing
//   deletes it.
// - Events are marked `cs: 1` (consented). Only marked events are eligible
//   for server-side GA4 forwarding.
// - If the collector POST is blocked (ad blocker killing fetch AND
//   sendBeacon), the pageview falls back to a tracking pixel - an image
//   request on the same origin that blockers rarely filter.
export const LEGACY_CONSENT_SCRIPT = String.raw`(function runLegacyConsentTracker(mountConsentBanner) {
  const script = document.currentScript;
  if (!script?.dataset.traksLegacy || location.protocol !== 'https:' ||
      navigator.globalPrivacyControl === true || navigator.doNotTrack === '1')
    return;
  let config;
  try {
    config = JSON.parse(script.dataset.traksLegacy);
  } catch {
    return;
  }
  const { siteKey, hosts, pages, sections = [], spa, appNotFound } = config ?? {};
  if (!siteKey || !Array.isArray(hosts) || !hosts.includes(location.hostname) || !pages)
    return;

  const endpoint = new URL('/api/event', script.src);
  const pixelEndpoint = new URL('/api/pixel.gif', script.src);
  const storageKey = 'tomstats-session-v1';
  const visitorCookie = 'tomstats-visitor-v1';
  const visitorMaxAge = 180 * 86400;
  const initial404 = script.hasAttribute('data-404') ? location.pathname : undefined;
  let allowed = false;
  let session;
  let previousPath;

  // First-party visitor token, ONLY for consented visitors. A random UUID
  // generated here - never derived from the device, the IP or the browsing
  // history - so it identifies nothing beyond "this browser said yes".
  function readVisitorCookie() {
    const prefix = visitorCookie + '=';
    for (const part of document.cookie.split(';')) {
      const value = part.trim();
      if (value.startsWith(prefix))
        return value.slice(prefix.length) || undefined;
    }
    return undefined;
  }
  function visitorToken() {
    if (!allowed)
      return undefined;
    const existing = readVisitorCookie();
    if (existing && /^[A-Za-z0-9_-]{8,64}$/.test(existing))
      return existing;
    try {
      const token = crypto.randomUUID();
      document.cookie = visitorCookie + '=' + token + '; Max-Age=' + visitorMaxAge +
        '; Path=/; Secure; SameSite=Lax';
      return token;
    } catch {
      return undefined;
    }
  }

  function send(path, event) {
    if (!session) {
      session = crypto.randomUUID();
      try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey));
        if (typeof saved?.id === 'string' && /^[a-f0-9-]{36}$/.test(saved.id) && saved.until > Date.now())
          session = saved.id;
        sessionStorage.setItem(storageKey, JSON.stringify({ id: session, until: Date.now() + 30 * 60 * 1000 }));
      } catch {}
    }
    const body = { t: event ? 'event' : 'pageview', s: siteKey, p: path, h: location.hostname,
      sid: session, cs: 1 };
    if (event)
      body.en = event;
    const token = visitorToken();
    if (token)
      body.vid = token;
    const payload = JSON.stringify(body);
    fetch(endpoint.href, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
      headers: { 'Content-Type': 'text/plain' }, body: payload,
    }).catch(() => {
      try {
        if (navigator.sendBeacon && navigator.sendBeacon(endpoint.href, payload))
          return;
      } catch {}
      try {
        // Pixel fallback: an image request the blocker did not filter.
        const params = new URLSearchParams({ s: siteKey, p: path, cs: '1' });
        if (token)
          params.set('vid', token);
        const image = new Image();
        image.decoding = 'async';
        image.src = pixelEndpoint.href + '?' + params.toString();
      } catch {}
    });
  }

  function visit() {
    if (!allowed)
      return;
    const pathname = location.pathname;
    const known = Object.hasOwn(pages, pathname);
    const missing = pathname === initial404 || (!known && appNotFound &&
      document.querySelector('.placeholder-page h1')?.textContent === 'Page introuvable');
    const page = missing ? '/404' : known ? pages[pathname]
      : sections.find(section => pathname.startsWith(section.prefix))?.page;
    if (page && page !== previousPath) {
      send(page);
      if (missing)
        send(page, '404');
    }
    previousPath = page;
  }

  function init() {
    mountConsentBanner({
      key: 'tomstats-consent-v1',
      maxAgeSeconds: visitorMaxAge,
      brand: 'TomStats',
      usesCookie: true,
      onChoice: choice => {
        const wasAllowed = allowed;
        allowed = choice?.allow === true;
        if (allowed)
          visit();
        else if (wasAllowed || choice?.allow === false) {
          session = previousPath = undefined;
          // Only push a deletion when the cookie is actually there - a first
          // refusal must not write anything.
          if (readVisitorCookie() !== undefined)
            try { document.cookie = visitorCookie + '=; Max-Age=0; Path=/; Secure; SameSite=Lax'; } catch {}
          try { sessionStorage.removeItem(storageKey); } catch {}
        }
      },
    });
    const root = appNotFound && document.getElementById('root');
    if (root)
      new MutationObserver(visit).observe(root, { childList: true, subtree: true });
  }
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', init, { once: true });
  else
    init();

  if (spa) {
    for (const method of ['pushState', 'replaceState']) {
      const original = history[method];
      history[method] = function (...args) {
        const result = original.apply(this, args);
        visit();
        return result;
      };
    }
    window.addEventListener('popstate', visit);
  }
})(${CONSENT_BANNER});`;
