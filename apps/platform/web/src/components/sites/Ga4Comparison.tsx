import type { ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { GA4_METRICS, SESSION_IDLE_SECONDS, type Ga4Report } from '@traks/shared';
import { ga4Api } from '@/lib/api';
import { ga4Comparison, type ComparisonDifference } from '@/lib/ga4-comparison';

const number = new Intl.NumberFormat();
const signed = new Intl.NumberFormat(undefined, { signDisplay: 'exceptZero' });
const percent = new Intl.NumberFormat(undefined, {
  style: 'percent',
  maximumFractionDigits: 1,
  signDisplay: 'exceptZero',
});
const labels = {
  views: [
    'Page views',
    'Views of allowed public pages, including repeats. Traks counts recorded 404s separately.',
    GA4_METRICS.screenPageViews[1],
  ],
  sessions: [
    'Sessions',
    `Consented sessions started after at least ${SESSION_IDLE_SECONDS / 60} minutes idle or on the first tracked visit.`,
    GA4_METRICS.sessions[1],
  ],
  audience: [
    'Audience',
    'Distinct consented browsers seen at least once in the range.',
    GA4_METRICS.activeUsers[1],
  ],
} as const;
const unavailable = {
  legacy:
    'This site uses legacy Traks tracking. Its history is available in Traks, where it has its own definitions.',
  'open-days': 'Choose a range ending before today (UTC) to compare complete Traks days.',
  'revision-boundary':
    'Choose complete days within a single Traks measurement configuration. The selected range includes a change or predates the new measurement.',
  'multiple-hosts':
    'This Traks configuration aggregates traffic across hosts or tracks a different host. Choose a range when Traks tracked only this exact host.',
  'no-traffic': 'Traks recorded no traffic rows for this host and range.',
  private:
    'This Traks configuration measures pages without cookies. It has no sessions or distinct browsers.',
  retention:
    'Traks keeps consented browsers and sessions for 30 days. Choose a shorter, recent range to compare sessions.',
  'no-consent-data': 'Traks has no consented browser data for this range.',
};
const numericCell = 'px-1 py-2 text-right tabular-nums [overflow-wrap:anywhere] sm:px-4';

function Figure({ value }: { value: number | null }): ReactElement | string {
  return value === null ? <abbr title="Unavailable">—</abbr> : number.format(value);
}

function Difference({ value }: { value: ComparisonDifference }): ReactElement {
  return value ? (
    <>
      {signed.format(value.count)}
      {value.relative !== null && (
        <span className="block text-xs">{percent.format(value.relative)}</span>
      )}
    </>
  ) : (
    <abbr title="Difference unavailable">—</abbr>
  );
}

export default function Ga4Comparison({
  siteId,
  hostname,
  range,
  report,
  googleError,
  googleLoading,
}: {
  siteId: string;
  hostname: string;
  range: { from: string; to: string };
  report?: Ga4Report;
  googleError: boolean;
  googleLoading: boolean;
}): ReactElement {
  const native = useQuery({
    queryKey: ['ga4', siteId, 'traks-comparison', hostname, range],
    queryFn: ({ signal }) => ga4Api.traksComparison(siteId, range, signal),
    staleTime: 120_000,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const result = ga4Comparison(
    { hostname, ...range },
    native.isError ? undefined : native.data,
    report
  );
  const { traks, google } = result;
  const traksUnavailable = traks && 'unavailable' in traks ? traks.unavailable : undefined;
  const audience = traks && 'audience' in traks ? traks.audience : undefined;
  const ga4Missing = google && !google.totals;

  return (
    <section
      className="min-w-0 rounded-[20px] bg-white p-4 shadow-float sm:p-6"
      aria-labelledby="ga4-comparison-heading"
    >
      <h2 id="ga4-comparison-heading" className="font-semibold">
        Traks and Google Analytics 4
      </h2>
      <p className="mt-1 break-words text-sm text-muted-foreground">
        <strong>{hostname}</strong> · {range.from} to {range.to}, inclusive. Each source reports its
        own counts. Differences use Google Analytics minus Traks and the percentage uses Traks as
        the baseline. A dash means unavailable. Recent GA4 counts may still change as Google
        processes visits.
      </p>
      <div aria-live="polite" className="mt-3 space-y-1 text-sm text-muted-foreground">
        {(native.isLoading || googleLoading) && <p>Loading source data…</p>}
        {native.isError && <p>Could not load Traks figures. Check the date range or try again.</p>}
        {native.data && !traks && !native.isError && (
          <p>Traks returned figures outside the selected host or dates.</p>
        )}
        {traksUnavailable && <p>{unavailable[traksUnavailable]}</p>}
        {audience && 'unavailable' in audience && <p>{unavailable[audience.unavailable]}</p>}
        {audience && 'sessions' in audience && audience.sessions === null && (
          <p>Traks recorded browsers but no session starts in this range.</p>
        )}
        {googleError && (
          <p>Google figures are unavailable. Check the property and your connection.</p>
        )}
        {report && !google && <p>Google returned figures outside the selected host or dates.</p>}
        {ga4Missing && (
          <p>
            {google.quality.totals.thresholded
              ? 'Google returned no totals and flagged privacy thresholds.'
              : 'Google returned no totals for this host and range. Check whether the linked property tracks this exact hostname.'}
          </p>
        )}
        {google && (
          <p>
            Traks days use UTC. GA4 totals use {google.timeZone ?? 'an unreported time zone'}.
            {!result.totalsAligned &&
              !traksUnavailable &&
              traks &&
              ' Differences require matching UTC reporting days.'}
            {result.totalsAligned &&
              !result.dailyAligned &&
              ' The GA4 daily report does not confirm UTC, so the daily comparison is hidden.'}
          </p>
        )}
        {result.totalsLimited && (
          <p>
            Google flagged privacy thresholds, sampling or incomplete totals. Differences for those
            totals are unavailable.
          </p>
        )}
      </div>
      <table className="mt-4 w-full table-fixed text-sm">
        <caption className="sr-only">Source totals and differences</caption>
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="w-[30%] pb-2 text-left">
              Metric
            </th>
            <th scope="col" className={numericCell}>
              Traks
            </th>
            <th scope="col" className={numericCell}>
              GA4
            </th>
            <th scope="col" className={numericCell}>
              Difference
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {result.rows.map(row => (
            <tr key={row.metric}>
              <th scope="row" className="py-2 text-left font-medium">
                {labels[row.metric][0]}
              </th>
              <td className={numericCell}>
                <Figure value={row.traks} />
              </td>
              <td className={numericCell}>
                <Figure value={row.ga4} />
              </td>
              <td className={numericCell}>
                <Difference value={row.difference} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mt-4 grid gap-2 text-sm text-muted-foreground">
        {Object.values(labels).map(([label, traks, google]) => (
          <div key={label}>
            <dt className="font-medium text-foreground">{label}</dt>
            <dd>
              <strong>Traks</strong> {traks} <strong>GA4</strong> {google}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-sm text-muted-foreground">
        Session differences are indicative. Consent, timeouts and collection rules can differ.
        Distinct browsers and active users measure different audiences, so there is no audience
        difference. A percentage is available only with a positive Traks baseline.
      </p>
      {result.days.some(day => day.traks !== null || day.ga4 !== null) && (
        <div className="mt-5 border-t pt-4">
          <h3 className="font-medium">Daily page views · UTC</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Gaps mean the source returned no row for that day.
            {result.dailyLimited &&
              ' Google flagged privacy thresholds, sampling or incomplete daily counts. Daily differences are unavailable.'}
          </p>
          <div className="h-52 min-w-0 overflow-hidden sm:h-64" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={result.days}>
                <CartesianGrid vertical={false} stroke="#ede9e5" />
                <XAxis
                  dataKey="date"
                  minTickGap={24}
                  tickFormatter={date => String(date).slice(5)}
                  tick={{ fontSize: 11 }}
                />
                <YAxis width={42} allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend />
                <Line
                  dataKey="traks"
                  name="Traks"
                  type="linear"
                  stroke="#3d3b4f"
                  strokeWidth={2}
                  dot={{ r: 2 }}
                  isAnimationActive={false}
                />
                <Line
                  dataKey="ga4"
                  name="GA4"
                  type="linear"
                  stroke="#98601e"
                  strokeWidth={2}
                  strokeDasharray="5 3"
                  dot={{ r: 2 }}
                  isAnimationActive={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
          <details className="mt-2">
            <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline">
              Daily figures and differences
            </summary>
            <table className="w-full table-fixed text-sm">
              <caption className="sr-only">Daily page views by source and difference (UTC)</caption>
              <thead className="border-b text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="w-[30%] text-left">
                    Date
                  </th>
                  <th scope="col" className={numericCell}>
                    Traks
                  </th>
                  <th scope="col" className={numericCell}>
                    GA4
                  </th>
                  <th scope="col" className={numericCell}>
                    Difference
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {result.days.map(day => (
                  <tr key={day.date}>
                    <th
                      scope="row"
                      className="py-2 text-left text-xs font-medium tabular-nums sm:text-sm"
                    >
                      {day.date}
                    </th>
                    <td className={numericCell}>
                      <Figure value={day.traks} />
                    </td>
                    <td className={numericCell}>
                      <Figure value={day.ga4} />
                    </td>
                    <td className={numericCell}>
                      <Difference value={day.difference} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </div>
      )}
    </section>
  );
}
