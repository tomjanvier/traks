// Browser source shared by the consented tracker and the legacy opt-in integration.
export const CONSENT_BANNER = String.raw`function mountConsentBanner({ key, maxAgeSeconds, brand, usesCookie = false, onChoice }) {
  const language = document.documentElement.lang || navigator.language || '';
  const french = /^fr(?:-|$)/i.test(language);
  const maxDays = maxAgeSeconds / 86400;
  const copy = french ? {
    settings: 'Confidentialité',
    title: 'Mesure d’audience',
    description: usesCookie
      ? brand + ' utilise un cookie pendant ' + maxDays + ' jours au maximum pour mesurer les visites. Vous pouvez retirer votre accord à tout moment.'
      : brand + ' mémorise une session dans ce navigateur pour mesurer les visites. Vous pouvez retirer votre accord à tout moment.',
    allow: 'Autoriser',
    deny: 'Refuser',
    withdraw: 'Retirer mon accord',
    accepted: 'Mesure autorisée.',
    declined: 'Mesure désactivée.',
    saveFailed: 'Le choix n’a pas pu être enregistré. La mesure est désactivée sur cette page.',
  } : {
    settings: 'Privacy',
    title: 'Audience measurement',
    description: usesCookie
      ? brand + ' uses a cookie for up to ' + maxDays + ' days to measure visits. You can withdraw consent at any time.'
      : brand + ' stores a session in this browser to measure visits. You can withdraw consent at any time.',
    allow: 'Allow',
    deny: 'Decline',
    withdraw: 'Withdraw consent',
    accepted: 'Measurement allowed.',
    declined: 'Measurement off.',
    saveFailed: 'Your choice could not be saved. Measurement is off on this page.',
  };

  function readChoice() {
    try {
      const saved = JSON.parse(window.localStorage.getItem(key));
      if (typeof saved?.allow === 'boolean' && Number.isFinite(saved.until) && saved.until > Date.now())
        return saved;
    } catch {}
  }

  function storeChoice(value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
      const saved = readChoice();
      if (saved?.allow === value.allow && saved.until === value.until)
        return true;
    } catch {}
    try { window.localStorage.removeItem(key); } catch {}
    return false;
  }

  function mount() {
    const host = document.createElement('div');
    host.lang = french ? 'fr' : 'en';
    Object.assign(host.style, {
      all: 'initial',
      display: 'block',
      position: 'fixed',
      left: 'max(0.75rem, env(safe-area-inset-left))',
      bottom: 'max(0.75rem, env(safe-area-inset-bottom))',
      zIndex: '2147483000',
    });
    const root = host.attachShadow({ mode: 'open' });
    const panel = document.createElement('section');
    const title = document.createElement('h2');
    const description = document.createElement('p');
    const buttons = document.createElement('div');
    const status = document.createElement('p');

    const font = '0.9375rem/1.45 system-ui, sans-serif';
    function button(label) {
      const el = document.createElement('button');
      el.type = 'button';
      el.textContent = label;
      Object.assign(el.style, {
        boxSizing: 'border-box', minHeight: '44px', padding: '0.5rem 0.875rem',
        border: '1px solid #667386', borderRadius: '0.5rem', background: '#fff',
        color: '#182436', font, fontWeight: '600', cursor: 'pointer',
      });
      return el;
    }
    const deny = button(copy.deny);
    const allow = button(copy.allow);
    for (const el of [deny, allow])
      el.style.flex = '1 1 8rem';

    // Scripted style properties work with a restrictive style-src, and the
    // shadow root keeps the site's button, heading and visibility rules out.
    const trigger = button(copy.settings);
    trigger.setAttribute('aria-expanded', 'false');
    Object.assign(trigger.style, { fontSize: '0.8125rem', boxShadow: '0 1px 5px #18243618' });
    panel.setAttribute('aria-labelledby', 'traks-consent-title');
    Object.assign(panel.style, {
      boxSizing: 'border-box', width: 'min(23rem, calc(100vw - max(0.75rem, env(safe-area-inset-left)) - max(0.75rem, env(safe-area-inset-right))))',
      maxHeight: 'calc(100vh - 2rem)', overflowY: 'auto', padding: '1rem',
      border: '1px solid #c1cad5', borderRadius: '0.875rem', boxShadow: '0 6px 24px #18243626',
      color: '#182436', background: '#fff', colorScheme: 'light', font, textAlign: 'start',
    });
    title.id = 'traks-consent-title';
    title.tabIndex = -1;
    title.textContent = copy.title;
    Object.assign(title.style, { margin: '0', fontSize: '1.0625rem', fontWeight: '700' });
    description.textContent = copy.description;
    Object.assign(description.style, { margin: '0.375rem 0 0.875rem', color: '#3d4d62' });
    Object.assign(buttons.style, { display: 'flex', flexWrap: 'wrap', gap: '0.5rem' });
    status.setAttribute('role', 'status');
    Object.assign(status.style, { margin: '0', color: '#3d4d62', fontSize: '0.875rem' });
    buttons.append(deny, allow);
    panel.append(title, description, buttons, status);

    let choice;
    let expiryTimer;
    let saveFailed = false;
    function open(focus = false) {
      trigger.setAttribute('aria-expanded', 'true');
      trigger.remove();
      root.append(panel);
      if (focus)
        title.focus();
    }
    function close(focus = false) {
      panel.remove();
      trigger.setAttribute('aria-expanded', 'false');
      root.append(trigger);
      if (focus)
        trigger.focus();
    }
    function setChoice(next) {
      window.clearTimeout(expiryTimer);
      choice = next;
      deny.textContent = choice?.allow ? copy.withdraw : copy.deny;
      status.textContent = saveFailed ? copy.saveFailed
        : choice ? (choice.allow ? copy.accepted : copy.declined) : '';
      status.style.marginTop = status.textContent ? '0.625rem' : '0';
      onChoice(choice);
      if (choice)
        expiryTimer = window.setTimeout(sync, Math.min(choice.until - Date.now(), 2_147_483_647));
    }

    function sync() {
      const saved = readChoice();
      const hadFocus = panel.contains(root.activeElement);
      const shouldClose = !!saved && saved.allow !== choice?.allow;
      saveFailed = false;
      setChoice(saved);
      if (!saved)
        open();
      else if (shouldClose)
        close(hadFocus);
    }
    function choose(allowed) {
      const next = { allow: allowed, until: Date.now() + maxAgeSeconds * 1000 };
      saveFailed = !storeChoice(next);
      if (!saveFailed)
        close(true);
      setChoice(saveFailed ? undefined : next);
    }

    trigger.addEventListener('click', () => open(true));
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
      }
    });
    deny.addEventListener('click', () => choose(false));
    allow.addEventListener('click', () => choose(true));
    window.addEventListener('storage', event => {
      if (event.key === key || event.key === null)
        sync();
    });
    window.addEventListener('pageshow', event => {
      if (event.persisted)
        sync();
    });
    sync();
    document.body.append(host);
  }

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  else
    mount();
}`;
