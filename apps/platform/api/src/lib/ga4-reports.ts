import {
  GA4_METRICS,
  type Ga4Property,
  type Ga4Report,
  type Ga4ReportQuality,
} from '@traks/shared';
import { Ga4Error, ga4Fetch, ga4RetryAfter } from './ga4-oauth';

export const ga4PropertyId = /^\d{1,20}$/;
const googleAdmin = 'https://analyticsadmin.googleapis.com/v1beta';
const googleData = 'https://analyticsdata.googleapis.com/v1beta';
const metricNames = Object.keys(GA4_METRICS) as (keyof typeof GA4_METRICS)[];
const deviceLabels = new Set(['desktop', 'mobile', 'tablet', 'smart tv', '(not set)', '(other)']);
const channelLabels = new Set([
  'Affiliates',
  'Audio',
  'Cross-network',
  'Direct',
  'Display',
  'Email',
  'Mobile Push Notifications',
  'Organic Search',
  'Organic Shopping',
  'Organic Social',
  'Organic Video',
  'Paid Other',
  'Paid Search',
  'Paid Shopping',
  'Paid Social',
  'Paid Video',
  'Referral',
  'SMS',
  'Unassigned',
  'AI Assistants',
  '(not set)',
  '(other)',
]);

export async function ga4Google<T>(url: string | URL, token: string, body?: unknown): Promise<T> {
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  if (body) headers.set('Content-Type', 'application/json');
  const res = await ga4Fetch(
    url,
    body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers }
  );
  if (res.ok) {
    return res.json<T>().catch(() => {
      throw new Ga4Error(502, 'Google Analytics returned an unreadable response.');
    });
  }
  if (res.status === 401)
    throw new Ga4Error(409, 'Google Analytics authorization expired.', undefined, true);
  if (res.status === 429)
    throw new Ga4Error(429, 'Google Analytics quota reached. Try again later.', ga4RetryAfter(res));
  if (res.status >= 500)
    throw new Ga4Error(503, 'Google Analytics is temporarily unavailable.', ga4RetryAfter(res, 30));
  if (res.status === 403 || res.status === 404) {
    const body = await res
      .json<{ error?: { details?: { reason?: string }[] } }>()
      .catch(() => null);
    if (body?.error?.details?.some(item => item.reason === 'SERVICE_DISABLED')) {
      throw new Ga4Error(
        503,
        'Enable the Google Analytics Admin and Data APIs in the Google Cloud project.'
      );
    }
    throw new Ga4Error(
      403,
      'Google denied access. Check the property permissions and Google API settings.'
    );
  }
  throw new Ga4Error(502, 'Google Analytics could not return this report.');
}

export async function ga4Properties(token: string, page?: string) {
  type Account = {
    displayName: string;
    propertySummaries?: { property: string; displayName: string }[];
  };
  const url = new URL(googleAdmin + '/accountSummaries');
  url.searchParams.set('pageSize', '20');
  if (page) url.searchParams.set('pageToken', page);
  const result = await ga4Google<{ accountSummaries?: Account[]; nextPageToken?: string }>(
    url,
    token
  );
  const properties: Ga4Property[] = [];
  for (const account of result.accountSummaries ?? []) {
    for (const item of account.propertySummaries ?? []) {
      const match = /^properties\/(\d{1,20})$/.exec(item.property);
      if (match)
        properties.push({ id: match[1], name: item.displayName, account: account.displayName });
    }
  }
  return { properties, nextPage: result.nextPageToken ?? null };
}

export async function ga4Property(token: string, propertyId: string): Promise<string> {
  const result = await ga4Google<{ name: string; displayName: string; deleteTime?: string }>(
    `${googleAdmin}/properties/${propertyId}`,
    token
  );
  if (result.name !== `properties/${propertyId}` || !result.displayName || result.deleteTime) {
    throw new Ga4Error(403, 'Choose an accessible, active GA4 property.');
  }
  return result.displayName;
}

const dayMs = 86_400_000;

function parseDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
}

export function ga4DateRange(from: string, to: string) {
  const start = parseDay(from);
  const end = parseDay(to);
  // A property may be one calendar day ahead of UTC. Google handles same-day freshness.
  const lastDay = Math.floor(Date.now() / dayMs) * dayMs + dayMs;
  if (
    !(start >= Date.UTC(2020, 0, 1) && end >= start && end - start < 366 * dayMs && end <= lastDay)
  ) {
    throw new Ga4Error(400, 'Choose valid dates up to 366 days apart, ending no later than today.');
  }
  return { startDate: from, endDate: to };
}

type GoogleRow = {
  dimensionValues?: { value: string }[];
  metricValues: { value: string }[];
};
type GoogleReport = {
  rows?: GoogleRow[];
  metadata?: {
    timeZone?: string;
    subjectToThresholding?: boolean;
    dataLossFromOtherRow?: boolean;
    samplingMetadatas?: unknown[];
    dataTruncationReasons?: unknown[];
    schemaRestrictionResponse?: { activeMetricRestrictions?: unknown[] };
  };
};

function reportQuality({ metadata }: GoogleReport): Ga4ReportQuality {
  return {
    timeZone: metadata?.timeZone ?? null,
    thresholded: Boolean(metadata?.subjectToThresholding),
    incomplete: Boolean(
      metadata?.dataLossFromOtherRow ||
      metadata?.samplingMetadatas?.length ||
      metadata?.dataTruncationReasons?.length ||
      metadata?.schemaRestrictionResponse?.activeMetricRestrictions?.length
    ),
  };
}

function value(row: GoogleRow, at: number): number {
  const raw = row.metricValues?.[at]?.value;
  const number = raw?.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(number) || number < 0)
    throw new Ga4Error(502, 'Google Analytics returned an incomplete report.');
  return number;
}

function groups(report: GoogleReport, labels: Set<string>) {
  const counts = new Map<string, number>();
  for (const row of report.rows ?? []) {
    const label = row.dimensionValues?.[0]?.value ?? '';
    const display = labels.has(label) ? label : '(other)';
    counts.set(display, (counts.get(display) ?? 0) + value(row, 0));
  }
  return Array.from(counts, ([label, sessions]) => ({ label, sessions })).sort(
    (a, b) => b.sessions - a.sessions
  );
}

export async function ga4Report(
  token: string,
  propertyId: string,
  hostname: string,
  date: ReturnType<typeof ga4DateRange>
): Promise<Ga4Report> {
  const totalsQuery = { metrics: metricNames.map(name => ({ name })), limit: '1' };
  const sessions = { name: 'sessions' };
  const requests = [
    totalsQuery,
    {
      dimensions: [{ name: 'date' }],
      metrics: [sessions, { name: 'screenPageViews' }],
      orderBys: [{ dimension: { dimensionName: 'date' } }],
      limit: '366',
    },
    { dimensions: [{ name: 'sessionDefaultChannelGroup' }], metrics: [sessions], limit: '40' },
    { dimensions: [{ name: 'deviceCategory' }], metrics: [sessions], limit: '12' },
  ].map(request => ({
    ...request,
    dateRanges: [date],
    dimensionFilter: {
      filter: {
        fieldName: 'hostName',
        stringFilter: { matchType: 'EXACT', value: hostname, caseSensitive: false },
      },
    },
  }));
  const { reports } = await ga4Google<{ reports?: GoogleReport[] }>(
    `${googleData}/properties/${propertyId}:batchRunReports`,
    token,
    { requests }
  );
  if (reports?.length !== requests.length)
    throw new Ga4Error(502, 'Google Analytics returned an incomplete report.');
  const [total, byDay, byChannel, byDevice] = reports;
  const row = total.rows?.[0];
  const totals = row
    ? (Object.fromEntries(metricNames.map((name, at) => [name, value(row, at)])) as NonNullable<
        Ga4Report['totals']
      >)
    : null;
  const daily = (byDay.rows ?? []).flatMap(row => {
    const raw = row.dimensionValues?.[0]?.value ?? '';
    if (!/^\d{8}$/.test(raw)) return [];
    const day = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`;
    if (!Number.isFinite(parseDay(day)) || day < date.startDate || day > date.endDate) return [];
    return [
      {
        date: day,
        sessions: value(row, 0),
        views: value(row, 1),
      },
    ];
  });
  return {
    source: 'ga4',
    from: date.startDate,
    to: date.endDate,
    hostname,
    timeZone: total.metadata?.timeZone ?? null,
    fetchedAt: Date.now(),
    limitedByGoogle: reports.some(report => {
      const quality = reportQuality(report);
      return quality.thresholded || quality.incomplete;
    }),
    quality: { totals: reportQuality(total), daily: reportQuality(byDay) },
    totals,
    daily,
    channels: groups(byChannel, channelLabels),
    devices: groups(byDevice, deviceLabels),
  };
}
