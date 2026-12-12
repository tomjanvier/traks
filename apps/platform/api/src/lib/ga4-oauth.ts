import type { Bindings } from '../types';

export const GA4_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly';
export const GA4_CALLBACK = '/api/ga4/callback';
export const GA4_STATE_SECONDS = 600;

type TokenSet = { access: string; refresh: string; expiresAt: number };
export type Ga4CredentialLocation = {
  siteId: string;
  workspaceId: string;
  userId: string;
  grantId: string;
};

export class Ga4Error extends Error {
  constructor(
    public readonly status: 400 | 403 | 409 | 429 | 502 | 503,
    message: string,
    public readonly retryAfter?: number,
    public readonly reconnect = false
  ) {
    super(message);
  }
}

export function ga4Config(env: Bindings) {
  const { GA4_CLIENT_ID, GA4_CLIENT_SECRET, GA4_REDIRECT_URI, GA4_TOKEN_KEY } = env;
  if (
    env.GA4_ENABLED !== 'true' ||
    !GA4_CLIENT_ID ||
    !GA4_CLIENT_SECRET ||
    !GA4_REDIRECT_URI ||
    !GA4_TOKEN_KEY ||
    !/^[\w-]{43}$/.test(GA4_TOKEN_KEY)
  )
    return null;

  let redirect: URL;
  try {
    redirect = new URL(GA4_REDIRECT_URI);
  } catch {
    return null;
  }
  if (!redirect || redirect.href !== redirect.origin + GA4_CALLBACK) return null;
  if (
    redirect.protocol !== 'https:' &&
    !(
      env.ENVIRONMENT !== 'production' &&
      redirect.protocol === 'http:' &&
      redirect.hostname === 'localhost'
    )
  )
    return null;

  return {
    clientId: GA4_CLIENT_ID,
    clientSecret: GA4_CLIENT_SECRET,
    redirect,
    tokenKey: GA4_TOKEN_KEY,
  };
}

export type Ga4Config = NonNullable<ReturnType<typeof ga4Config>>;

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

function fromBase64Url(value: string) {
  return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), c =>
    c.charCodeAt(0)
  );
}

export function ga4Random(): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(32)));
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export async function ga4Hash(value: string): Promise<string> {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value))));
}

function ga4CipherContext(location: Ga4CredentialLocation) {
  const { siteId, workspaceId, userId, grantId } = location;
  return encoder.encode(JSON.stringify(['traks-ga4-v1', siteId, workspaceId, userId, grantId]));
}

export async function sealGa4Tokens(
  config: Ga4Config,
  location: Ga4CredentialLocation,
  tokens: TokenSet
) {
  const key = await crypto.subtle.importKey(
    'raw',
    fromBase64Url(config.tokenKey),
    'AES-GCM',
    false,
    ['encrypt']
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const result = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: ga4CipherContext(location) },
    key,
    encoder.encode(JSON.stringify(tokens))
  );
  return `v1.${base64Url(iv)}.${base64Url(new Uint8Array(result))}`;
}

export async function openGa4Tokens(
  config: Ga4Config,
  location: Ga4CredentialLocation,
  ciphertext: string
): Promise<TokenSet> {
  try {
    const [version, iv, value] = ciphertext.split('.');
    if (version !== 'v1') throw new Error();
    const key = await crypto.subtle.importKey(
      'raw',
      fromBase64Url(config.tokenKey),
      'AES-GCM',
      false,
      ['decrypt']
    );
    const result = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(iv), additionalData: ga4CipherContext(location) },
      key,
      fromBase64Url(value)
    );
    return JSON.parse(decoder.decode(result)) as TokenSet;
  } catch {
    throw new Ga4Error(409, 'Reconnect Google Analytics to restore access.', undefined, true);
  }
}

export function ga4ConsentUrl(config: Ga4Config, state: string, challenge: string): string {
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirect.href,
    scope: GA4_SCOPE,
    state,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent select_account',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

export async function ga4Fetch(url: string | URL, init: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
    });
    if (response.status >= 300 && response.status < 400) {
      throw new Ga4Error(502, 'Google Analytics returned an unexpected redirect.');
    }
    return response;
  } catch (error) {
    if (error instanceof Ga4Error) throw error;
    throw new Ga4Error(503, 'Google Analytics is temporarily unavailable.', 30);
  }
}

export function ga4RetryAfter(res: Response, fallback = 60): number {
  const value = res.headers.get('Retry-After');
  if (!value) return fallback;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? Math.min(3600, Math.max(fallback, seconds)) : fallback;
}

export async function ga4TokenRequest(
  config: Ga4Config,
  grant: { code: string; verifier: string } | { refresh: string }
): Promise<TokenSet> {
  const params: Record<string, string> =
    'code' in grant
      ? {
          grant_type: 'authorization_code',
          code: grant.code,
          code_verifier: grant.verifier,
          redirect_uri: config.redirect.href,
        }
      : {
          grant_type: 'refresh_token',
          refresh_token: grant.refresh,
        };
  const response = await ga4Fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      ...params,
    }),
  });
  const result = await response
    .json<{
      error?: string;
      access_token?: string;
      refresh_token?: string;
      scope?: string;
      expires_in?: number;
    }>()
    .catch(() => null);
  if (result?.error === 'invalid_grant') {
    throw new Ga4Error(
      409,
      'Google Analytics authorization expired or was revoked. Reconnect Google.',
      undefined,
      true
    );
  }
  if (response.status === 429)
    throw new Ga4Error(
      429,
      'Google connection quota reached. Try again later.',
      ga4RetryAfter(response)
    );
  if (response.status >= 500)
    throw new Ga4Error(
      503,
      'Google Analytics is temporarily unavailable.',
      ga4RetryAfter(response, 30)
    );
  if (
    !response.ok ||
    !result?.access_token ||
    !result.expires_in ||
    !Number.isFinite(result.expires_in) ||
    result.expires_in <= 0
  ) {
    throw new Ga4Error(502, 'Google Analytics could not authorize this connection.');
  }
  const scopes = result.scope?.trim().split(/\s+/);
  if (
    (scopes && (scopes.length !== 1 || scopes[0] !== GA4_SCOPE)) ||
    (!scopes && 'code' in grant)
  ) {
    throw new Ga4Error(403, 'Google did not grant the requested read-only Analytics access.');
  }
  const refresh = result.refresh_token || ('refresh' in grant ? grant.refresh : null);
  if (!refresh) throw new Ga4Error(409, 'Google did not grant continued access. Reconnect Google.');
  return { access: result.access_token, refresh, expiresAt: Date.now() + result.expires_in * 1000 };
}
