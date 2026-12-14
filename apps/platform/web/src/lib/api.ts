import { hc } from 'hono/client';
import type { AppType } from '@traks/platform-api';
import type {
  BotGroup,
  Ga4Status,
  Ga4Property,
  Ga4Report,
  TraksComparison,
  MeasurementConfig,
  MeasurementMode,
  MeasurementOverview,
  MeasurementRevision,
  MeasurementRules,
  PeriodParam,
} from '@traks/shared';
import { authClient } from '@/lib/auth-client';

/** Click-to-filter params, passed through to the analytics endpoints. */
export interface AnalyticsFilters {
  page?: string;
  source?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  country?: string;
  region?: string;
  city?: string;
  browser?: string;
  os?: string;
  device?: string;
  /** Custom properties every row must carry: canonical JSON from propsFilterValue(). */
  props?: string;
}

// Same-origin: /api/* is served by the API worker via a zone route in prod
// and the vite proxy in dev, so the Access cookie is attached automatically.
const client = hc<AppType>('');

/** API failure carrying the HTTP status, so callers can distinguish an
 *  expired session (401) or a missing site (404) from a transient 5xx. */
export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** 401/403/404/409 are decisions, not blips - retrying them just multiplies load. */
export const isRetryableError = (err: unknown): boolean =>
  !(err instanceof ApiError) || ![401, 403, 404, 409].includes(err.status);

async function assertOk(res: Response): Promise<void> {
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = `API error ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
      // Only take `error` when it is genuinely a sentence. Some validation
      // responses put an object there, which used to render as
      // "[object Object]" in place of the actual reason.
      const candidate = [parsed?.error, parsed?.message].find(v => typeof v === 'string' && v);
      if (candidate) message = candidate as string;
    } catch {
      if (text) message = `${message}: ${text}`;
    }
    // An expired session must land on /login rather than leaving every panel
    // showing "failed to load" against a dashboard the user can't refresh.
    if (res.status === 401 && !window.location.pathname.startsWith('/login')) {
      window.location.href = '/login';
    }
    throw new ApiError(res.status, message);
  }
}

/** Better Auth client calls return {data, error} - normalize to throwing
 *  ApiError so react-query error paths stay identical to the REST calls. */
function unwrap<T>(res: {
  data: T | null;
  error: { message?: string; status?: number } | null;
}): T {
  if (res.error) {
    throw new ApiError(res.error.status ?? 500, res.error.message || 'Request failed');
  }
  return res.data as T;
}

/** Org plugin requires a slug; derive one from the name, uniqued by suffix. */
function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
  return `${base || 'workspace'}-${Math.random().toString(36).slice(2, 8)}`;
}

export const api = {
  // Current user
  async getMe(): Promise<any> {
    const res = await client.api.me.$get();
    await assertOk(res);
    return res.json();
  },

  // Workspaces - reads come from the custom aggregation endpoint (role +
  // siteCount + bootstrap); lifecycle goes through the org plugin.
  async getWorkspaces(): Promise<any> {
    const res = await client.api.workspaces.$get();
    await assertOk(res);
    return res.json();
  },

  async createWorkspace(data: { name: string }): Promise<any> {
    const org = unwrap(
      await authClient.organization.create({ name: data.name, slug: slugify(data.name) })
    );
    return { data: org };
  },

  async updateWorkspace(workspaceId: string, data: { name: string }): Promise<any> {
    const org = unwrap(
      await authClient.organization.update({
        organizationId: workspaceId,
        data: { name: data.name },
      })
    );
    return { data: org };
  },

  async deleteWorkspace(workspaceId: string): Promise<any> {
    unwrap(await authClient.organization.delete({ organizationId: workspaceId }));
    return { ok: true };
  },

  // Members
  async getMembers(workspaceId: string): Promise<any> {
    const res = await client.api.workspaces[':id'].members.$get({ param: { id: workspaceId } });
    await assertOk(res);
    return res.json();
  },

  async removeMember(workspaceId: string, memberEmail: string): Promise<any> {
    unwrap(
      await authClient.organization.removeMember({
        organizationId: workspaceId,
        memberIdOrEmail: memberEmail,
      })
    );
    return { ok: true };
  },

  async leaveWorkspace(workspaceId: string): Promise<any> {
    unwrap(await authClient.organization.leave({ organizationId: workspaceId }));
    return { ok: true };
  },

  // Invitations - created/canceled/accepted via the org plugin; the row id
  // IS the invite-link token. Public preview stays a custom endpoint (the
  // plugin's getInvitation requires a session the invitee doesn't have).
  async createInvitation(
    workspaceId: string,
    data: { email: string; role?: 'owner' | 'member' }
  ): Promise<any> {
    const invitation = unwrap<{ id: string }>(
      await authClient.organization.inviteMember({
        organizationId: workspaceId,
        email: data.email,
        role: data.role ?? 'member',
      })
    );
    return { data: invitation, token: invitation.id };
  },

  async getInvitations(workspaceId: string): Promise<any> {
    const invitations = unwrap<
      { id: string; email: string; role: string; status: string; expiresAt: Date | string }[]
    >(await authClient.organization.listInvitations({ query: { organizationId: workspaceId } }));
    const pending = (invitations ?? []).filter(
      inv => inv.status === 'pending' && new Date(inv.expiresAt).getTime() > Date.now()
    );
    return { data: pending };
  },

  async revokeInvitation(_workspaceId: string, invitationId: string): Promise<any> {
    unwrap(await authClient.organization.cancelInvitation({ invitationId }));
    return { ok: true };
  },

  async getInvitation(token: string): Promise<any> {
    const res = await client.api.invitations[':token'].$get({ param: { token } });
    await assertOk(res);
    return res.json();
  },

  async acceptInvitation(token: string): Promise<any> {
    const accepted = unwrap<{ member: { organizationId: string } }>(
      await authClient.organization.acceptInvitation({ invitationId: token })
    );
    return { data: { workspaceId: accepted.member.organizationId } };
  },

  // Sites
  async getSites(workspaceId?: string): Promise<any> {
    const res = await client.api.sites.$get({
      query: workspaceId ? { workspaceId } : {},
    });
    await assertOk(res);
    return res.json();
  },

  async createSite(data: {
    name: string;
    domain: string;
    timezone?: string;
    workspaceId?: string;
  }): Promise<any> {
    const res = await client.api.sites.$post({ json: data });
    await assertOk(res);
    return res.json();
  },

  async getSite(siteId: string): Promise<any> {
    const res = await client.api.sites[':id'].$get({ param: { id: siteId } });
    await assertOk(res);
    return res.json();
  },

  async getMeasurement(
    siteId: string,
    days: '7' | '30' = '7',
    revision?: number
  ): Promise<{
    data: {
      config: MeasurementConfig;
      history: MeasurementRevision[];
      overview: MeasurementOverview;
    };
  }> {
    const res = await client.api.sites[':id'].measurement.$get({
      param: { id: siteId },
      query: { days, ...(revision ? { revision: String(revision) } : {}) },
    });
    await assertOk(res);
    const result = await res.json();
    if (!('data' in result)) throw new Error('Missing measurement data');
    return result;
  },

  async updateMeasurement(
    siteId: string,
    data: MeasurementRules & { expectedRevision: number; mode: MeasurementMode }
  ): Promise<void> {
    const res = await client.api.sites[':id'].measurement.$patch({
      param: { id: siteId },
      json: data,
    });
    await assertOk(res);
  },

  async updateSite(
    siteId: string,
    data: { name: string; domain: string; timezone?: string }
  ): Promise<any> {
    const res = await client.api.sites[':id'].$patch({ param: { id: siteId }, json: data });
    await assertOk(res);
    return res.json();
  },

  // GA4 server-side forwarding (Measurement Protocol). The API secret is
  // write-only: GET never returns it.
  async getGa4Forwarding(siteId: string): Promise<{ enabled: boolean; measurementId: string }> {
    const res = await client.api.sites[':id']['ga4-forwarding'].$get({ param: { id: siteId } });
    await assertOk(res);
    return res.json().then((body: { data?: any }) => body?.data ?? body);
  },

  async updateGa4Forwarding(
    siteId: string,
    data: { enabled: boolean; measurementId: string; apiSecret: string }
  ): Promise<any> {
    const res = await client.api.sites[':id']['ga4-forwarding'].$patch({
      param: { id: siteId },
      json: data,
    });
    await assertOk(res);
    return res.json();
  },

  async setAllSitesTimezone(timezone: string, workspaceId?: string): Promise<any> {
    const res = await client.api.sites.timezone.$post({ json: { timezone, workspaceId } });
    await assertOk(res);
    return res.json();
  },

  async deleteSite(siteId: string): Promise<any> {
    const res = await client.api.sites[':id'].$delete({ param: { id: siteId } });
    await assertOk(res);
    return res.json();
  },

  // Goals
  /** Public dashboard switches (owners). Send only what changes. */
  async updateSiteSharing(
    siteId: string,
    data: {
      public?: boolean;
      publicGoals?: boolean;
      publicFunnels?: boolean;
      publicEvents?: boolean;
    }
  ): Promise<any> {
    const res = await client.api.sites[':id'].sharing.$patch({ param: { id: siteId }, json: data });
    await assertOk(res);
    return res.json();
  },

  async getGoals(siteId: string): Promise<any> {
    const res = await client.api.sites[':id'].goals.$get({ param: { id: siteId } });
    await assertOk(res);
    return res.json();
  },

  async createGoal(
    siteId: string,
    data: {
      name: string;
      type: 'event' | 'page';
      target: string;
      propKey?: string;
      propValue?: string;
    }
  ): Promise<any> {
    const res = await client.api.sites[':id'].goals.$post({ param: { id: siteId }, json: data });
    await assertOk(res);
    return res.json();
  },

  async updateGoal(
    siteId: string,
    goalId: string,
    data: {
      name: string;
      type: 'event' | 'page';
      target: string;
      propKey?: string;
      propValue?: string;
    }
  ): Promise<any> {
    const res = await client.api.sites[':id'].goals[':goalId'].$patch({
      param: { id: siteId, goalId },
      json: data,
    });
    await assertOk(res);
    return res.json();
  },

  async deleteGoal(siteId: string, goalId: string): Promise<any> {
    const res = await client.api.sites[':id'].goals[':goalId'].$delete({
      param: { id: siteId, goalId },
    });
    await assertOk(res);
    return res.json();
  },

  // Personal API tokens (MCP / coding-agent access)
  async getTokens(workspaceId?: string): Promise<any> {
    const res = await client.api.tokens.$get({ query: workspaceId ? { workspaceId } : {} });
    await assertOk(res);
    return res.json();
  },

  async createToken(data: {
    name: string;
    scope: 'read' | 'manage';
    workspaceId: string;
  }): Promise<any> {
    const res = await client.api.tokens.$post({ json: data });
    await assertOk(res);
    return res.json();
  },

  async revokeToken(tokenId: string): Promise<any> {
    const res = await client.api.tokens[':tokenId'].$delete({ param: { tokenId } });
    await assertOk(res);
    return res.json();
  },

  async getSegments(siteId: string): Promise<any> {
    const res = await client.api.sites[':id'].segments.$get({ param: { id: siteId } });
    await assertOk(res);
    return res.json();
  },

  async createSegment(
    siteId: string,
    data: { name: string; filters: Record<string, string> }
  ): Promise<any> {
    const res = await client.api.sites[':id'].segments.$post({
      param: { id: siteId },
      json: data,
    });
    await assertOk(res);
    return res.json();
  },

  async deleteSegment(siteId: string, segmentId: string): Promise<any> {
    const res = await client.api.sites[':id'].segments[':segmentId'].$delete({
      param: { id: siteId, segmentId },
    });
    await assertOk(res);
    return res.json();
  },

  async getFunnels(siteId: string): Promise<any> {
    const res = await client.api.sites[':id'].funnels.$get({ param: { id: siteId } });
    await assertOk(res);
    return res.json();
  },

  async createFunnel(
    siteId: string,
    data: {
      name: string;
      steps: { type: 'event' | 'page'; target: string; propKey?: string; propValue?: string }[];
    }
  ): Promise<any> {
    const res = await client.api.sites[':id'].funnels.$post({ param: { id: siteId }, json: data });
    await assertOk(res);
    return res.json();
  },

  async updateFunnel(
    siteId: string,
    funnelId: string,
    data: {
      name: string;
      steps: { type: 'event' | 'page'; target: string; propKey?: string; propValue?: string }[];
    }
  ): Promise<any> {
    const res = await client.api.sites[':id'].funnels[':funnelId'].$patch({
      param: { id: siteId, funnelId },
      json: data,
    });
    await assertOk(res);
    return res.json();
  },

  async deleteFunnel(siteId: string, funnelId: string): Promise<any> {
    const res = await client.api.sites[':id'].funnels[':funnelId'].$delete({
      param: { id: siteId, funnelId },
    });
    await assertOk(res);
    return res.json();
  },

  async getFunnelStats(
    siteId: string,
    funnelId: string,
    period: PeriodParam,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.funnel[':funnelId'].$get({
      param: { siteId, funnelId },
      query: { period, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getGoalStats(
    siteId: string,
    period: PeriodParam,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.goals.$get({
      param: { siteId },
      query: { period, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  // Analytics
  async getBatchStats(period: PeriodParam, siteIds?: string[]): Promise<any> {
    const query: { period: PeriodParam; siteIds?: string } = { period };
    if (siteIds && siteIds.length > 0) {
      query.siteIds = siteIds.join(',');
    }
    const res = await client.api.analytics.batch.stats.$get({ query });
    await assertOk(res);
    return res.json();
  },

  async getAllStats(siteId: string, period: PeriodParam): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.all.$get({
      param: { siteId },
      query: { period },
    });
    await assertOk(res);
    return res.json();
  },

  async getMainStats(
    siteId: string,
    period: PeriodParam,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.main.$get({
      param: { siteId },
      query: { period, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getTimeseries(
    siteId: string,
    period: PeriodParam,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.timeseries.$get({
      param: { siteId },
      query: { period, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getTopPages(
    siteId: string,
    period: PeriodParam,
    type: 'top' | 'entry' | 'exit',
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.pages.$get({
      param: { siteId },
      query: { period, type, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getLinks(
    siteId: string,
    period: PeriodParam,
    type: 'outbound' | 'download',
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.links.$get({
      param: { siteId },
      query: { period, type, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getTopReferrers(
    siteId: string,
    period: PeriodParam,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.referrers.$get({
      param: { siteId },
      query: { period, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getAiSources(
    siteId: string,
    period: PeriodParam,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats['ai-sources'].$get({
      param: { siteId },
      query: { period, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getUtm(
    siteId: string,
    period: PeriodParam,
    type: 'source' | 'medium' | 'campaign',
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.utm.$get({
      param: { siteId },
      query: { period, type, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getLocations(
    siteId: string,
    period: PeriodParam,
    type: 'country' | 'region' | 'city',
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.locations.$get({
      param: { siteId },
      query: { period, type, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getDevices(
    siteId: string,
    period: PeriodParam,
    type: 'browser' | 'os' | 'device' | 'size',
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.devices.$get({
      param: { siteId },
      query: { period, type, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getRealtime(siteId: string, filters?: AnalyticsFilters): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.realtime.$get({
      param: { siteId },
      query: { ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getEvents(siteId: string, period: PeriodParam, filters?: AnalyticsFilters): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.events.$get({
      param: { siteId },
      query: { period, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getWebmcp(siteId: string, period: PeriodParam, filters?: AnalyticsFilters): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.webmcp.$get({
      param: { siteId },
      query: { period, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  async getBots(
    siteId: string,
    period: PeriodParam,
    filters?: AnalyticsFilters,
    group?: BotGroup
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.bots.$get({
      param: { siteId },
      query: { period, ...filters, ...(group ? { group } : {}) },
    });
    await assertOk(res);
    return res.json();
  },

  /** Pages viewed right after ('next') or before ('prev') `path`. */
  async getPaths(
    siteId: string,
    period: PeriodParam,
    kind: 'next' | 'prev',
    path: string,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.paths.$get({
      param: { siteId },
      query: { period, kind, path, ...filters },
    });
    await assertOk(res);
    return res.json();
  },

  /** Tagged visits per UTM value and how many completed a goal (any goal
   *  when `goalId` is omitted). */
  async getAttribution(
    siteId: string,
    period: PeriodParam,
    type: 'source' | 'medium' | 'campaign',
    goalId?: string,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats.attribution.$get({
      param: { siteId },
      query: { period, type, ...filters, ...(goalId ? { goal: goalId } : {}) },
    });
    await assertOk(res);
    return res.json();
  },

  async getEventProps(
    siteId: string,
    period: PeriodParam,
    event: string,
    filters?: AnalyticsFilters
  ): Promise<any> {
    const res = await client.api.analytics[':siteId'].stats['event-props'].$get({
      param: { siteId },
      query: { period, event, ...filters },
    });
    await assertOk(res);
    return res.json();
  },
};

// These routes are session-only and private. Google credentials never reach the SPA.
async function ga4Request<T>(siteId: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/ga4/sites/${encodeURIComponent(siteId)}/${path}`, {
    ...init,
    cache: 'no-store',
  });
  await assertOk(res);
  return res.json() as Promise<T>;
}

export const ga4Api = {
  status: (siteId: string): Promise<Ga4Status> => ga4Request<Ga4Status>(siteId, 'status'),
  connect: (siteId: string): Promise<{ authorizationUrl: string }> =>
    ga4Request<{ authorizationUrl: string }>(siteId, 'connect', { method: 'POST' }),
  properties: (
    siteId: string,
    page: string | null
  ): Promise<{ properties: Ga4Property[]; nextPage: string | null }> =>
    ga4Request<{ properties: Ga4Property[]; nextPage: string | null }>(
      siteId,
      page ? `properties?${new URLSearchParams({ page })}` : 'properties'
    ),
  link: (siteId: string, propertyId: string): Promise<{ ok: boolean }> =>
    ga4Request<{ ok: boolean }>(siteId, 'property', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ propertyId }),
    }),
  disconnect: (siteId: string): Promise<{ ok: boolean }> =>
    ga4Request<{ ok: boolean }>(siteId, 'connection', { method: 'DELETE' }),
  report: (siteId: string, range: { from: string; to: string }): Promise<Ga4Report> =>
    ga4Request<Ga4Report>(siteId, `report?${new URLSearchParams(range)}`),
  traksComparison: (
    siteId: string,
    range: { from: string; to: string },
    signal: AbortSignal
  ): Promise<TraksComparison> =>
    ga4Request<TraksComparison>(siteId, `traks-comparison?${new URLSearchParams(range)}`, {
      signal,
    }),
};
