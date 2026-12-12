import { ACTIVE_SAMPLE_SECONDS, MEASUREMENT_COOKIE_SECONDS } from '@traks/shared';
import { CONSENT_BANNER } from './consent-banner';

// The collector serves this browser script verbatim across build targets.
const scriptBody = String.raw`(function runMeasurementTracker(maxCookieSeconds, sampleSeconds, mountConsentBanner) {
  const script = document.currentScript;
  if (!script?.dataset.traks || window.location.protocol !== 'https:')
    return;
  const config = JSON.parse(script.dataset.traks);
  if (!config.hosts.includes(window.location.hostname))
    return;
  const endpoint = new URL('/api/measure/v1', script.src);
  const scope = { site: config.site, revision: config.revision };
  const cookieName = '__Host-traks-' + config.siteId;
  const cookieFlags = '; Path=/; Secure; SameSite=Lax';
  let consentEnd = 0;
  let consentGeneration = 0;
  let expiryTimer = 0;
  let sampleTimer = 0;
  let lastInteraction = 0;
  let navigation = 0;
  let recordedPage;
  let viewRequest;
  let firstCookieView = true;
  const sampleInterval = sampleSeconds * 1000;
  const idleTabLimit = 60_000;
  const browser = navigator;
  function optedOut() {
    return browser.globalPrivacyControl === true || browser.doNotTrack === '1';
  }
  function post(url, payload) {
    return fetch(url.href, {
      method: 'POST',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'text/plain' },
      keepalive: true,
      body: JSON.stringify(payload),
    });
  }
  function browserToken(expectedToken) {
    const prefix = cookieName + '=';
    const old = document.cookie
      .split('; ')
      .find(part => part.startsWith(prefix))
      ?.slice(prefix.length);
    const now = Date.now();
    const [existingToken, oldDeadline] = (old ?? '').split('.');
    const validOld = /^[a-f0-9]{32}$/.test(existingToken) && Number(oldDeadline) > now;
    if (expectedToken && (!validOld || existingToken !== expectedToken))
      return undefined;
    const deadline = Math.min(consentEnd, now + maxCookieSeconds * 1000, validOld ? Number(oldDeadline) : Infinity);
    const age = Math.floor((deadline - now) / 1000);
    if (age <= 0)
      return undefined;
    if (validOld && deadline === Number(oldDeadline))
      return { token: existingToken, deadline };
    const token = validOld
      ? existingToken
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const value = prefix + token + '.' + deadline;
    document.cookie = value + '; Max-Age=' + age + cookieFlags;
    return document.cookie.split('; ').includes(value) ? { token, deadline } : undefined;
  }
  function sourceCategory() {
    // The referrer is used only here, after consent, to choose a fixed category.
    // Unknown domains, paths, query strings and fragments are never submitted.
    if (!document.referrer)
      return 'direct';
    let host;
    try {
      host = new URL(document.referrer).hostname;
    } catch {
      return 'other';
    }
    if (config.hosts.includes(host) || host === window.location.hostname)
      return 'internal';
    const inGroup = domains => domains.some(domain => host === domain || host.endsWith('.' + domain));
    const searchHosts = ['google.com', 'google.fr', 'google.co.uk', 'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'ecosia.org', 'qwant.com', 'search.brave.com'];
    if (searchHosts.includes(host.replace(/^www\./, '')))
      return 'search';
    if (inGroup(['facebook.com', 'instagram.com', 'linkedin.com', 'reddit.com', 't.co', 'x.com', 'twitter.com', 'bsky.app', 'youtube.com', 'tiktok.com', 'pinterest.com']))
      return 'social';
    return 'other';
  }
  function stopSampling() {
    window.clearTimeout(sampleTimer);
    sampleTimer = 0;
  }
  function canSend(page) {
    return page && !optedOut() && consentEnd > Date.now() &&
      page.deadline > Date.now() && page.generation === consentGeneration &&
      page.navigation === navigation && config.pages[page.index] === window.location.pathname;
  }
  function sample() {
    sampleTimer = 0;
    const page = recordedPage;
    if (!canSend(page) || document.visibilityState !== 'visible' ||
      Date.now() - lastInteraction > idleTabLimit)
      return;
    void post(endpoint, { ...scope, mode: 'cookie', page: page.index, browser: page.token, kind: 'activity' })
      .then(response => {
        if (response.ok && recordedPage === page)
          scheduleSample();
      })
      .catch(() => undefined);
  }
  function scheduleSample() {
    if (!sampleTimer && canSend(recordedPage) && document.visibilityState === 'visible')
      sampleTimer = window.setTimeout(sample, sampleInterval);
  }
  function noteInteraction() {
    lastInteraction = Date.now();
    scheduleSample();
  }
  async function report(notFound, currentNavigation) {
    if (optedOut())
      return;
    const pathname = window.location.pathname;
    const page = notFound ? -1 : config.pages.indexOf(pathname);
    if (!notFound && page < 0)
      return;
    const mode = config.mode;
    if (mode === 'private') {
      await post(endpoint, { ...scope, mode, page });
      return;
    }
    const generation = consentGeneration;
    if (consentEnd <= Date.now())
      return;
    const allowed = await post(new URL(endpoint.href + '/authorize'), scope);
    if (!allowed.ok ||
      currentNavigation !== navigation ||
      generation !== consentGeneration ||
      consentEnd <= Date.now() ||
      optedOut() ||
      pathname !== window.location.pathname)
      return;
    if (page === -1) {
      await post(endpoint, { ...scope, mode, page });
      return;
    }
    const identity = browserToken();
    if (!identity)
      return;
    const source = firstCookieView ? sourceCategory() : 'internal';
    firstCookieView = false;
    const result = await post(endpoint, { ...scope, mode, page, browser: identity.token, kind: 'view', source });
    const recorded = { ...identity, index: page, generation, navigation: currentNavigation };
    if (result.ok && canSend(recorded)) {
      recordedPage = recorded;
      if (document.visibilityState === 'visible')
        noteInteraction();
    }
  }
  let firstPage = script.hasAttribute('data-404');
  function trackCurrentPage() {
    navigation++;
    stopSampling();
    recordedPage = undefined;
    viewRequest = report(firstPage, navigation).catch(() => undefined);
  }
  window.addEventListener('traks:page', event => {
    firstPage = event.detail?.notFound === true;
    trackCurrentPage();
  });
  if (config.mode === 'private') {
    trackCurrentPage();
    return;
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible')
      noteInteraction();
    else
      stopSampling();
  });
  for (const type of ['pointerdown', 'keydown', 'scroll']) {
    window.addEventListener(type, event => {
      if (event.isTrusted && document.visibilityState === 'visible' && canSend(recordedPage))
        noteInteraction();
    }, { passive: true });
  }
  window.addEventListener('traks:conversion', event => {
    const name = event.detail?.name;
    // The integration supplies only a name from the installation configuration.
    // A strict shape also rejects accidental form values or other properties.
    if (!config.conversions?.includes(name) || Object.keys(event.detail).length !== 1)
      return;
    const currentNavigation = navigation;
    const generation = consentGeneration;
    void viewRequest?.then(() => {
      const page = recordedPage;
      if (currentNavigation === navigation && generation === consentGeneration && canSend(page))
        return post(endpoint, { ...scope, mode: 'cookie', page: page.index, browser: page.token, kind: 'conversion', event: name });
    }).catch(() => undefined);
  });
  function clearConsent() {
    consentGeneration++;
    consentEnd = 0;
    window.clearTimeout(expiryTimer);
    stopSampling();
    recordedPage = undefined;
    document.cookie = cookieName + '=; Max-Age=0' + cookieFlags;
  }
  function scheduleExpiry() {
    const remaining = consentEnd - Date.now();
    if (remaining <= 0)
      clearConsent();
    else
      expiryTimer = window.setTimeout(scheduleExpiry, Math.min(remaining, 2_147_483_647));
  }
  function applyConsent(signal) {
    if (signal?.granted === false || optedOut()) {
      clearConsent();
      return;
    }
    if (signal?.granted !== true || !Number.isFinite(signal.expiresAt))
      return;
    const end = signal.expiresAt;
    if (end <= Date.now()) {
      clearConsent();
      return;
    }
    const firstGrant = consentEnd <= Date.now();
    window.clearTimeout(expiryTimer);
    consentEnd = end;
    const page = recordedPage;
    if (page && end < page.deadline) {
      const updated = browserToken(page.token);
      if (updated)
        page.deadline = updated.deadline;
      else {
        stopSampling();
        recordedPage = undefined;
      }
    }
    scheduleExpiry();
    if (firstGrant)
      trackCurrentPage();
  }
  if (mountConsentBanner) {
    if (optedOut())
      return;
    mountConsentBanner({
      key: 'traks-consent-v1:' + config.siteId,
      maxAgeSeconds: maxCookieSeconds,
      brand: 'Traks',
      usesCookie: true,
      onChoice: choice => {
        if (choice?.allow)
          applyConsent({ granted: true, expiresAt: choice.until });
        else if (choice?.allow === false || consentEnd)
          applyConsent({ granted: false });
      },
    });
  } else {
    window.addEventListener('traks:consent', event => applyConsent(event.detail));
    window.dispatchEvent(new Event('traks:ready'));
  }
})`;
const args = `${MEASUREMENT_COOKIE_SECONDS}, ${ACTIVE_SAMPLE_SECONDS}`;
export const MEASUREMENT_SCRIPT = `${scriptBody}(${args});`;
export const MEASUREMENT_SCRIPT_WITH_CONSENT = `${scriptBody}(${args}, ${CONSENT_BANNER});`;
