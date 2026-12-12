import type { Ga4Report, TraksComparison } from '@traks/shared';

type Scope = { hostname: string; from: string; to: string };
export type ComparisonDifference = { count: number; relative: number | null } | null;
type PairedCounts = { traks: number | null; ga4: number | null; difference: ComparisonDifference };
type Comparison = {
  traks: TraksComparison | undefined;
  google: Ga4Report | undefined;
  days: ({ date: string } & PairedCounts)[];
  totalsAligned: boolean;
  dailyAligned: boolean;
  totalsLimited: boolean;
  dailyLimited: boolean;
  rows: ({ metric: 'views' | 'sessions' | 'audience' } & PairedCounts)[];
};

function matchesScope(report: Scope, scope: Scope): boolean {
  return report.hostname === scope.hostname && report.from === scope.from && report.to === scope.to;
}

function isUtc(zone?: string | null): boolean {
  if (!zone) return false;
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone === 'UTC';
  } catch {
    return false;
  }
}

function comparisonDifference(
  traks: number | null,
  google: number | null,
  comparable: boolean
): ComparisonDifference {
  if (!comparable || traks === null || google === null) return null;
  const count = google - traks;
  return { count, relative: traks === 0 ? null : count / traks };
}

export function ga4Comparison(
  scope: Scope,
  traksReport?: TraksComparison,
  ga4Report?: Ga4Report
): Comparison {
  const traks = traksReport && matchesScope(traksReport, scope) ? traksReport : undefined;
  const google = ga4Report && matchesScope(ga4Report, scope) ? ga4Report : undefined;
  const native = traks && !('unavailable' in traks) ? traks : undefined;
  const audience =
    native?.audience && !('unavailable' in native.audience) ? native.audience : undefined;
  const totalsAligned = Boolean(native && google && isUtc(google.quality.totals.timeZone));
  const dailyAligned = totalsAligned && isUtc(google?.quality.daily.timeZone);
  const totalsLimited = Boolean(
    google?.quality.totals.thresholded || google?.quality.totals.incomplete
  );
  const dailyLimited = Boolean(
    google?.quality.daily.thresholded || google?.quality.daily.incomplete
  );

  const days: Comparison['days'] = [];
  if (dailyAligned && native && google) {
    const nativeDates = new Map(native.daily.map(day => [day.date, day.views]));
    const googleDates = new Map(google.daily.map(day => [day.date, day.views]));
    for (let ts = Date.parse(scope.from); ts <= Date.parse(scope.to); ts += 86_400_000) {
      const date = new Date(ts).toISOString().slice(0, 10);
      const traks = nativeDates.get(date) ?? null;
      const ga4 = googleDates.get(date) ?? null;
      days.push({ date, traks, ga4, difference: comparisonDifference(traks, ga4, !dailyLimited) });
    }
  }
  const canCompare = totalsAligned && !totalsLimited;
  const views = native?.views ?? null;
  const sessions = audience?.sessions ?? null;
  const googleViews = google?.totals?.screenPageViews ?? null;
  const googleSessions = google?.totals?.sessions ?? null;
  return {
    traks,
    google,
    days,
    totalsAligned,
    dailyAligned,
    totalsLimited,
    dailyLimited,
    rows: [
      {
        metric: 'views',
        traks: views,
        ga4: googleViews,
        difference: comparisonDifference(views, googleViews, canCompare),
      },
      {
        metric: 'sessions',
        traks: sessions,
        ga4: googleSessions,
        difference: comparisonDifference(sessions, googleSessions, canCompare),
      },
      {
        metric: 'audience',
        traks: audience?.browsers ?? null,
        ga4: google?.totals?.activeUsers ?? null,
        difference: null,
      },
    ],
  };
}
