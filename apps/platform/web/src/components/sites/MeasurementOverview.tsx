import { useState, type ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import {
  MEASUREMENT_CONVERSIONS,
  type MeasurementBreakdown,
  type MeasurementConfig,
} from '@traks/shared';
import { Button } from '@/components/ui/button';
import { TimeseriesChart } from '@/components/analytics/TimeseriesChart';
import { formatDuration, formatNumber } from '@/lib/utils';
import { api } from '@/lib/api';
import { MeasurementInstall, MeasurementSettings, modeName } from './Measurement';

const card = 'min-w-0 rounded-[20px] bg-white p-5 shadow-float sm:p-6';

const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const categoryLabels: Record<string, string> = {
  direct: 'Direct or unreported',
  internal: 'Internal navigation',
  search: 'Search',
  social: 'Social',
  other: 'Other sites',
  mobile: 'Mobile',
  tablet: 'Tablet',
  desktop: 'Desktop',
  unknown: 'Unknown',
  ...MEASUREMENT_CONVERSIONS,
};

function Breakdown({ title, rows }: { title: string; rows: MeasurementBreakdown[] }): ReactElement {
  return (
    <section className={card}>
      <h2 className="mb-3 text-lg font-semibold">{title}</h2>
      {rows.length ? (
        <dl className="divide-y divide-border text-sm">
          {rows.map(({ label, count }) => (
            <div className="flex items-center justify-between gap-3 py-2" key={label}>
              <dt className="min-w-0 break-words">{categoryLabels[label] ?? label}</dt>
              <dd className="shrink-0 tabular-nums">{formatNumber(count)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">No data for this period.</p>
      )}
    </section>
  );
}

export interface MeasurementSite {
  id: string;
  domain: string;
  name: string;
  timezone?: string;
  public?: boolean;
  publicGoals?: boolean;
  publicFunnels?: boolean;
  publicEvents?: boolean;
  role: 'owner' | 'member';
  ga4Available?: boolean;
  measurementRevision: number;
  measurement: MeasurementConfig | null;
  legacyMeasurementUntil: string | null;
  apiKeys: { key: string }[];
}

export function MeasurementOverview({
  site,
  openArchive,
  openEdit,
  openDelete,
}: {
  site: MeasurementSite & { measurement: MeasurementConfig };
  openArchive: () => void;
  openEdit: () => void;
  openDelete: () => void;
}): ReactElement {
  const [days, setDays] = useState<'7' | '30'>('7');
  const [revision, setRevision] = useState<number>();
  const [settings, setSettings] = useState(false);
  const current = site.measurement;
  const [receiptChecked, setReceiptChecked] = useState(false);
  const selected = revision ?? current.revision;
  const stats = useQuery({
    queryKey: ['measurement', site.id, selected, days],
    queryFn: () => api.getMeasurement(site.id, days, selected),
  });
  const active = selected === current.revision;
  const overview = stats.data?.data.overview;
  const config = stats.data?.data.config ?? current;
  const history = stats.data?.data.history ?? [current];
  const consented = overview?.consented;
  const hasConversions = !!config.conversions?.length;
  const metrics: { label: string; value: string | number | undefined }[] = [
    { label: 'Page views', value: overview?.pageviews },
    { label: '404s', value: overview?.notFound },
  ];
  if (overview?.browsers !== undefined)
    metrics.push({ label: 'Consenting browsers', value: overview.browsers });
  if (consented) {
    metrics.push(
      { label: 'Sessions', value: consented.sessions },
      { label: 'Returning browsers', value: consented.returningBrowsers },
      { label: 'Engaged sessions', value: consented.engagedSessions },
      {
        label: 'Engagement rate',
        value: consented.sessions
          ? percent.format(consented.engagedSessions / consented.sessions)
          : undefined,
      },
      {
        label: 'Avg. active time per session',
        value:
          consented.averageActiveSeconds === null
            ? undefined
            : formatDuration(consented.averageActiveSeconds),
      }
    );
    if (hasConversions)
      metrics.push(
        { label: 'Sessions with a conversion', value: consented.convertedSessions },
        {
          label: 'Session conversion rate',
          value: consented.sessions
            ? percent.format(consented.convertedSessions / consented.sessions)
            : undefined,
        }
      );
  }
  const chartData = overview?.days.map(row => ({
    date: row.day,
    pageviews: row.pageviews,
  }));
  const siteKey = site.apiKeys[0]?.key;
  const received = overview && overview.pageviews + overview.notFound > 0;
  return (
    <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-7 sm:py-9">
      <Link
        to="/portal/sites"
        className="inline-flex items-center gap-2 rounded text-sm font-medium text-muted-foreground"
      >
        <ArrowLeft size={16} aria-hidden="true" /> Sites
      </Link>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words text-2xl font-bold sm:text-3xl">{site.name}</h1>
          <p className="break-all text-sm text-muted-foreground">
            {site.domain} · {modeName(config.mode)}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          Period
          <select
            className="rounded-lg border border-border bg-white px-3 py-2"
            value={days}
            onChange={event => setDays(event.target.value === '30' ? '30' : '7')}
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
        </label>
      </header>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex flex-wrap items-center gap-2">
          Measurement history
          <select
            className="max-w-full rounded-lg border border-border bg-white px-3 py-2"
            value={selected}
            onChange={event =>
              setRevision(
                Number(event.target.value) === current.revision
                  ? undefined
                  : Number(event.target.value)
              )
            }
          >
            {history.map(item => (
              <option key={item.revision} value={item.revision}>
                {new Date(item.changedAt).toLocaleString(undefined, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}{' '}
                · {modeName(item.mode)}
              </option>
            ))}
          </select>
        </label>
        {site.legacyMeasurementUntil && (
          <Button type="button" variant="ghost" size="sm" onClick={openArchive}>
            View previous analytics
          </Button>
        )}
      </div>
      {stats.isError && (
        <p role="alert" className="text-sm text-destructive">
          Measurement could not load.{' '}
          <button className="underline" onClick={() => void stats.refetch()}>
            Retry
          </button>
        </p>
      )}
      <div className={`grid grid-cols-2 gap-3 sm:grid-cols-3 ${consented ? 'lg:grid-cols-5' : ''}`}>
        {metrics.map(({ label, value }) => (
          <div className={card} key={label}>
            <p className="text-sm font-medium text-muted-foreground">{label}</p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">
              {typeof value === 'number' ? formatNumber(value) : (value ?? '—')}
            </p>
          </div>
        ))}
      </div>
      {overview?.mode === 'cookie' && overview.browsers === undefined && (
        <p className="text-sm text-muted-foreground">
          Session and browser reports are available for the latest 30 days.
        </p>
      )}
      {consented && (
        <details className="text-sm text-muted-foreground">
          <summary className="cursor-pointer font-medium">How sessions are counted</summary>
          <p className="mt-2">
            A session begins on an allowed page and ends after 30 minutes without measured activity.
            An engaged session has 10 seconds of estimated active time, two page views, or a
            configured conversion. Returning browsers have a previous session in the same
            measurement configuration, within the retention window. Sessions are dated by their
            start in UTC.
          </p>
        </details>
      )}
      <section className={card}>
        <h2 className="mb-1 text-lg font-semibold">Page views over time</h2>
        <p className="text-xs text-muted-foreground">Days in UTC</p>
        <TimeseriesChart
          data={chartData}
          isLoading={stats.isLoading}
          isError={stats.isError}
          metric="pageviews"
          bare
        />
      </section>
      {!stats.isLoading && !stats.isError && (
        <div className="grid items-start gap-5 lg:grid-cols-2">
          <Breakdown
            title="Public pages"
            rows={overview?.pages.map(({ page, views }) => ({ label: page, count: views })) ?? []}
          />
          {consented && (
            <>
              <Breakdown title="Entry pages" rows={consented.entrancePages} />
              <Breakdown title="Session sources" rows={consented.sources} />
              <Breakdown title="Devices" rows={consented.devices} />
              <Breakdown title="Browser families" rows={consented.browserFamilies} />
              {hasConversions && <Breakdown title="Conversions" rows={consented.conversions} />}
            </>
          )}
        </div>
      )}
      {site.role === 'owner' && (
        <section className={card}>
          <h2 className="mb-3 text-lg font-semibold">Installation</h2>
          <Button
            type="button"
            variant="outline"
            aria-expanded={settings}
            className="mb-4"
            onClick={() => setSettings(value => !value)}
          >
            {settings ? 'Close settings' : 'Measurement settings'}
          </Button>
          {settings ? (
            <MeasurementSettings
              key={current.revision}
              siteId={site.id}
              domain={site.domain}
              revision={current.revision}
              config={current}
              onSave={() => {
                setSettings(false);
                setRevision(undefined);
                setReceiptChecked(false);
              }}
            />
          ) : siteKey ? (
            <MeasurementInstall
              siteId={site.id}
              siteKey={siteKey}
              config={current}
              checking={stats.isFetching && receiptChecked}
              received={
                active && !stats.isError && (receiptChecked || received) ? !!received : undefined
              }
              onCheck={() => {
                setRevision(undefined);
                setReceiptChecked(true);
                if (active) void stats.refetch();
              }}
            />
          ) : (
            <p className="text-sm text-muted-foreground">No active install key.</p>
          )}
        </section>
      )}
      {site.role === 'owner' && (
        <footer className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={openEdit}>
            Edit site
          </Button>
          <Button type="button" variant="ghost" onClick={openDelete}>
            Delete site
          </Button>
        </footer>
      )}
    </main>
  );
}
