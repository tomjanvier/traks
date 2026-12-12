import { CONSENT_BANNER } from './consent-banner';

// Compatibility for TomStats sites whose deployed wrapper posted to /api/event
// after opt-in. Regular legacy /t.js and the two measurement modes are separate.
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
  const storageKey = 'tomstats-session-v1';
  const initial404 = script.hasAttribute('data-404') ? location.pathname : undefined;
  let allowed = false;
  let session;
  let previousPath;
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
    const body = { t: event ? 'event' : 'pageview', s: siteKey, p: path, h: location.hostname, sid: session };
    if (event)
      body.en = event;
    fetch(endpoint.href, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', keepalive: true,
      headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body),
    }).catch(() => undefined);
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
      maxAgeSeconds: 180 * 86400,
      brand: 'TomStats',
      onChoice: choice => {
        const wasAllowed = allowed;
        allowed = choice?.allow === true;
        if (allowed)
          visit();
        else if (wasAllowed || choice?.allow === false) {
          session = previousPath = undefined;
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
