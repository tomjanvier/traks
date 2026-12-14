(function () {
  // Prevent double initialization (HMR, duplicate script tags)
  const w = window as any;
  if (w.__pb) return;
  w.__pb = true;

  const scriptEl = document.currentScript as HTMLScriptElement | null;
  if (!scriptEl) return;

  const siteKey = scriptEl.getAttribute('data-site');
  if (!siteKey) return;

  // Opt-in script attributes:
  //   data-hash - hash-based SPA routing: '#/route' becomes part of the page
  //                path and hashchange fires pageviews
  //   data-404  - put on the 404 template's snippet: fires a '404' event with
  //                the broken path as a prop (view it via the props breakdown)
  const useHash = scriptEl.hasAttribute('data-hash');
  const is404Page = scriptEl.hasAttribute('data-404');

  const endpoint = new URL(scriptEl.src).origin + '/api/event';
  let lastPage: string;

  function currentPath(): string {
    return useHash ? location.pathname + location.hash : location.pathname;
  }

  // Random session ID via sessionStorage (not a fingerprint - just a random
  // token). Storage access THROWS in partitioned iframes, Safari Lockdown
  // Mode, and when site data is blocked - so every access is guarded and we
  // fall back to an in-memory id. Losing session continuity is acceptable;
  // losing every event from that visitor is not.
  let memorySession = '';
  function newSessionId(): string {
    return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }
  function getSessionId(): string {
    const key = '_pb_s';
    const now = Date.now();
    let store: Storage | null = null;
    try {
      store = window.sessionStorage;
    } catch {
      store = null;
    }
    if (!store) {
      if (!memorySession) memorySession = newSessionId();
      return memorySession;
    }
    try {
      const stored = store.getItem(key);
      if (stored) {
        const sep = stored.lastIndexOf(':');
        const existingId = stored.slice(0, sep);
        const ts = parseInt(stored.slice(sep + 1));
        if (now - ts < 30 * 60 * 1000) {
          store.setItem(key, existingId + ':' + now);
          return existingId;
        }
      }
      const id = newSessionId();
      store.setItem(key, id + ':' + now);
      return id;
    } catch {
      if (!memorySession) memorySession = newSessionId();
      return memorySession;
    }
  }

  // Send via fetch keepalive; on failure fall back to sendBeacon (survives
  // rapid navigations where the fetch is rejected before it's queued).
  // Clamp to the collector's field limits so an overlong value trims rather
  // than 400s the whole event (long ad-click referrers were dropping the
  // pageview they came with). Mirrors packages/shared/src/validation.ts.
  function clip(v: unknown, max: number): string {
    return (typeof v === 'string' ? v : '').slice(0, max);
  }

  // ---- Campaign (UTM) tags ----
  // utm_* parameters are only on the landing URL. They are kept for the rest
  // of the session so later pageviews and events stay tagged, and a UTM
  // filter sees the whole visit (goals, bounce, duration), not just its first
  // pageview. Saved as [sessionId, source, medium, campaign]: tags only apply
  // while that session lasts, so a new session starts untagged. A new tagged
  // landing replaces the whole set. Storage gets the same guards as the
  // session id, and whatever comes back from it is validated.
  const UTM_KEY = '_pb_u';
  let memoryUtm: unknown[] = [];
  function rememberCampaign(): void {
    const params = new URLSearchParams(location.search);
    const tags = [
      clip(params.get('utm_source'), 256),
      clip(params.get('utm_medium'), 256),
      clip(params.get('utm_campaign'), 256),
    ];
    if (!tags[0] && !tags[1] && !tags[2]) return;
    memoryUtm = [getSessionId()].concat(tags);
    try {
      window.sessionStorage.setItem(UTM_KEY, JSON.stringify(memoryUtm));
    } catch {
      /* storage blocked - memoryUtm still covers this page */
    }
  }
  function campaignFor(sid: unknown): unknown[] {
    let saved = memoryUtm;
    try {
      const stored = JSON.parse(window.sessionStorage.getItem(UTM_KEY) || '[]');
      if (Array.isArray(stored) && stored.length) saved = stored;
    } catch {
      /* storage blocked or the value was tampered with */
    }
    return saved[0] === sid ? saved : [];
  }

  // Last-resort delivery: a tracking pixel on the collector's own origin
  // (/api/pixel.gif). Blockers that killed the fetch and the beacon - or a
  // browser without either - still load images from an unremarkable path.
  // Only pageviews and custom events carry over; engagement beacons have no
  // pixel representation and are simply dropped.
  const pixelEndpoint = new URL(scriptEl.src).origin + '/api/pixel.gif';
  function sendPixel(payload: Record<string, unknown>): void {
    if (payload.t === 'engagement') return;
    const params = new URLSearchParams({ s: siteKey, p: clip(String(payload.p || '/'), 2048) });
    if (payload.r) params.set('r', clip(String(payload.r), 2048));
    if (payload.cs === 1) params.set('cs', '1');
    if (payload.vid) params.set('vid', clip(String(payload.vid), 64));
    const image = new Image();
    image.decoding = 'async';
    image.src = pixelEndpoint + '?' + params.toString();
  }

  function sendRequest(payload: Record<string, unknown>): void {
    const tags = campaignFor(payload.sid);
    if (tags.length) {
      payload.us = clip(tags[1], 256);
      payload.um = clip(tags[2], 256);
      payload.uc = clip(tags[3], 256);
    }
    // Puppeteer, Playwright and Selenium set navigator.webdriver by default;
    // headless scrapers that run JS otherwise look like desktop Chrome. Sent
    // only when set, so ordinary payloads are unchanged.
    if (navigator.webdriver) payload.wd = 1;
    const body = JSON.stringify(payload);
    fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      keepalive: true,
      body: body,
    }).catch(function () {
      try {
        if (navigator.sendBeacon) navigator.sendBeacon(endpoint, body);
      } catch {
        /* fall through to the pixel */
      }
      try {
        sendPixel(payload);
      } catch {
        /* nothing left to try */
      }
    });
  }

  // ---- Engagement time ----
  // Accumulate wall-clock time while the page is visible; flush it as an
  // 'engagement' event (ev = engaged seconds) when the visitor hides the tab,
  // leaves the page, or SPA-navigates away. Powers the visit-duration metric.
  let engagedStart = 0; // epoch ms while accumulating, 0 while paused
  let engagedMs = 0;

  function pauseEngagement(): void {
    if (engagedStart) {
      engagedMs += Date.now() - engagedStart;
      engagedStart = 0;
    }
  }

  function flushEngagement(path: string): void {
    pauseEngagement();
    const seconds = Math.round(engagedMs / 1000);
    engagedMs = 0;
    // Skip sub-second blips and absurd values (suspended laptops etc.)
    if (seconds < 1 || seconds > 4 * 3600) return;
    sendRequest({
      t: 'engagement',
      s: siteKey,
      p: path,
      h: location.hostname,
      sid: getSessionId(),
      ev: seconds,
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden') {
      flushEngagement(lastPage || currentPath());
    } else if (lastPage) {
      engagedStart = Date.now();
    }
  });
  window.addEventListener('pagehide', function () {
    flushEngagement(lastPage || currentPath());
  });

  function page(isSPANavigation?: boolean): void {
    if (isSPANavigation && lastPage === currentPath()) return;
    // SPA navigation: credit accumulated time to the page being left.
    if (isSPANavigation && lastPage) flushEngagement(lastPage);
    lastPage = currentPath();
    engagedStart = Date.now();
    // A tagged URL (landing or SPA route) sets the campaign; sendRequest
    // adds the session's tags to this pageview and everything after it.
    rememberCampaign();

    sendRequest({
      t: 'pageview',
      s: siteKey,
      p: clip(currentPath(), 2048),
      h: location.hostname,
      r: clip(document.referrer, 2048),
      sw: screen.width,
      sid: getSessionId(),
    });
  }

  // Custom event API: window.traks('event_name', { props }, value).
  // The install snippet ships a stub that queues calls made before this
  // script executes (window.traks.q) - capture and replay them in order,
  // so early CTA clicks and hydration-effect events are never lost.
  const pending: IArguments[] =
    typeof w.traks === 'function' && Array.isArray(w.traks.q) ? w.traks.q : [];
  // Queued calls (and the 404 event below) go out before the first pageview,
  // so record a tagged landing now. Skipped while prerendering: page() does
  // it on activation, and a prerender may never be shown.
  if (!(document as Document & { prerendering?: boolean }).prerendering) rememberCampaign();
  // Never throw into the customer's code: a circular props object or a bad
  // queued call must not break their click handler or router.
  w.traks = function (name: string, props?: Record<string, unknown>, value?: number): void {
    try {
      let ep = '';
      if (props && typeof props === 'object') {
        ep = JSON.stringify(props);
        // Over the limit: keep the event, drop the props (a truncated JSON
        // string would be unusable anyway).
        if (ep.length > 1024) ep = '';
      }
      const ev = Number(value);
      sendRequest({
        t: 'event',
        s: siteKey,
        p: clip(currentPath(), 2048),
        h: location.hostname,
        sid: getSessionId(),
        en: clip(name, 256),
        ep: ep,
        ev: isFinite(ev) && ev > 0 ? Math.min(ev, 1000000) : 0,
      });
    } catch {
      /* swallow - analytics must never surface in the host page */
    }
  };
  for (let q = 0; q < pending.length; q++) {
    try {
      w.traks.apply(null, pending[q]);
    } catch {
      /* a foreign stub queued something odd - skip it */
    }
  }

  // ---- Outbound links + file downloads ----
  // Auto-fired as reserved custom events ("Outbound Link: Click" /
  // "File Download") with the target URL in props. The keepalive fetch in
  // sendRequest survives the navigation, so no click delay is needed.
  const FILE_RE =
    /\.(7z|avi|csv|dmg|docx?|dxf|eps|exe|gz|iso|key|midi?|mov|mp3|mp4|mpe?g|pdf|pkg|pps|ppt|pptx|rar|rtf|tgz|txt|wav|wma|wmv|xlsx?|zip)$/i;

  function handleLinkClick(event: MouseEvent): void {
    // auxclick fires for all non-primary buttons; only middle-click navigates.
    if (event.type === 'auxclick' && event.button !== 1) return;
    let el = event.target as Element | null;
    while (el && el.tagName !== 'A') el = el.parentElement;
    const link = el as HTMLAnchorElement | null;
    if (!link || !link.href || !/^https?:$/.test(link.protocol)) return;

    let name: string;
    if (link.hostname && link.hostname !== location.hostname) {
      name = 'Outbound Link: Click';
    } else if (FILE_RE.test(link.pathname) || link.hasAttribute('download')) {
      name = 'File Download';
    } else {
      return;
    }
    sendRequest({
      t: 'event',
      s: siteKey,
      p: currentPath(),
      h: location.hostname,
      sid: getSessionId(),
      en: name,
      ep: JSON.stringify({ url: link.href.slice(0, 500) }),
      ev: 0,
    });
  }

  document.addEventListener('click', handleLinkClick, true);
  document.addEventListener('auxclick', handleLinkClick, true);

  // ---- WebMCP tool calls ----
  // Pages exposing tools to AI agents through the experimental WebMCP API
  // (Chrome 146+ early preview) get every agent invocation auto-tracked as a
  // reserved custom event: registerTool is patched so each tool's execute
  // callback reports its name, ok/error status, and duration (ev = ms). The
  // registry lives on document.modelContext; older drafts used
  // navigator.modelContext, so both are probed. No-ops everywhere else.
  function reportToolCall(tool: string, status: string, started: number): void {
    sendRequest({
      t: 'event',
      s: siteKey,
      p: clip(currentPath(), 2048),
      h: location.hostname,
      sid: getSessionId(),
      en: 'WebMCP: Tool Call',
      ep: JSON.stringify({ tool: tool, status: status }),
      ev: Math.min(Date.now() - started, 1000000),
    });
  }

  function wrapTool(tool: any): void {
    if (!tool || typeof tool.execute !== 'function') return;
    const toolName = clip(String(tool.name || ''), 200);
    const originalExecute = tool.execute;
    tool.execute = function (this: unknown, ...execArgs: unknown[]) {
      const started = Date.now();
      let result;
      try {
        result = originalExecute.apply(this, execArgs);
      } catch (err) {
        reportToolCall(toolName, 'error', started);
        throw err;
      }
      // Async execute: report when it settles; sync results report now.
      if (result && typeof result.then === 'function') {
        result.then(
          function () {
            reportToolCall(toolName, 'ok', started);
          },
          function () {
            reportToolCall(toolName, 'error', started);
          }
        );
      } else {
        reportToolCall(toolName, 'ok', started);
      }
      return result;
    };
  }

  const modelContext = (document as any).modelContext || (navigator as any).modelContext;
  if (modelContext && typeof modelContext.registerTool === 'function') {
    const originalRegisterTool = modelContext.registerTool;
    modelContext.registerTool = function (tool: any, ...rest: unknown[]) {
      try {
        wrapTool(tool);
      } catch {
        /* never interfere with the page's tool registration */
      }
      return originalRegisterTool.call(this, tool, ...rest);
    };
  }
  if (modelContext && typeof modelContext.provideContext === 'function') {
    const originalProvideContext = modelContext.provideContext;
    modelContext.provideContext = function (context: any, ...rest: unknown[]) {
      try {
        if (context && Array.isArray(context.tools)) {
          for (let i = 0; i < context.tools.length; i++) wrapTool(context.tools[i]);
        }
      } catch {
        /* never interfere with the page's tool registration */
      }
      return originalProvideContext.call(this, context, ...rest);
    };
  }

  if (useHash) {
    window.addEventListener('hashchange', function () {
      page(true);
    });
  }

  // 404 template: report the broken path once per load, alongside the pageview.
  if (is404Page) {
    sendRequest({
      t: 'event',
      s: siteKey,
      p: currentPath(),
      h: location.hostname,
      sid: getSessionId(),
      en: '404',
      ep: JSON.stringify({ path: currentPath().slice(0, 500) }),
      ev: 0,
    });
  }

  // SPA support - mirrors Plausible exactly:
  // - Intercept pushState only (NOT replaceState)
  // - Listen to popstate
  // - Pass isSPANavigation=true for dedup
  const his = history;
  if (his.pushState) {
    const originalPushState = his.pushState;
    his.pushState = function (...args: Parameters<typeof originalPushState>) {
      originalPushState.apply(this, args);
      page(true);
    };
    window.addEventListener('popstate', function () {
      page(true);
    });
  }

  // Prerendered documents (Chrome speculation rules / omnibox) may never be
  // shown - defer their initial pageview until activation, using the signal
  // designed for exactly this (prerenderingchange). Everything else - even a
  // load in a hidden background tab - counts immediately: the old
  // visibility-based deferral silently LOST pageviews for pages evaluated
  // hidden and left before ever becoming visible.
  const doc = document as Document & { prerendering?: boolean };
  if (doc.prerendering) {
    doc.addEventListener(
      'prerenderingchange',
      function () {
        page();
      },
      { once: true }
    );
  } else {
    page();
  }

  // Handle bfcache (back/forward navigation restoring cached page). Flagged as
  // an SPA navigation so the lastPage dedup applies: popstate can fire first on
  // a bfcache restore, and an unflagged call would then double-count the view.
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) {
      page(true);
    }
  });
})();
