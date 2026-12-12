import { lazy, Suspense, useState, type ReactElement } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GA4_METRICS, type Ga4Report } from '@traks/shared';
import { TimeseriesChart } from '@/components/analytics/TimeseriesChart';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ga4Api } from '@/lib/api';
import { formatDuration, formatNumber } from '@/lib/utils';

const Ga4Comparison = lazy(() => import('./Ga4Comparison'));

const section = 'min-w-0 rounded-[20px] bg-white p-5 shadow-float sm:p-6';
const selectClass = 'min-h-10 w-full rounded-md border border-input bg-white px-3 text-sm';
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const formatDay = (date: Date): string => date.toISOString().slice(0, 10);

function defaultRange(): { from: string; to: string } {
  const now = Date.now();
  return {
    from: formatDay(new Date(now - 28 * 86_400_000)),
    to: formatDay(new Date(now - 86_400_000)),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Google Analytics is unavailable.';
}

function Group({ title, rows }: { title: string; rows: Ga4Report['devices'] }): ReactElement {
  return (
    <section className={section}>
      <h3 className="mb-2 font-semibold">{title}</h3>
      {rows.length ? (
        <dl className="divide-y divide-border text-sm">
          {rows.map(row => (
            <div className="flex items-center justify-between gap-3 py-2" key={row.label}>
              <dt className="capitalize">{row.label}</dt>
              <dd className="tabular-nums">{formatNumber(row.sessions)}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">No sessions to show.</p>
      )}
    </section>
  );
}

function Report({ report }: { report: Ga4Report }): ReactElement {
  const [series, setSeries] = useState<'pageviews' | 'sessions'>('sessions');
  return (
    <>
      <div className={section}>
        <h3 className="font-semibold">Totals for the selected range</h3>
        <dl className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {(Object.keys(GA4_METRICS) as (keyof typeof GA4_METRICS)[]).map(key => {
            const [label, definition] = GA4_METRICS[key];
            const value = report.totals?.[key];
            return (
              <div className="min-w-0 rounded-md border p-3" key={key}>
                <dt className="text-sm font-medium">{label}</dt>
                <dd className="my-1 text-2xl font-semibold tabular-nums">
                  {value === undefined
                    ? '—'
                    : key === 'engagementRate'
                      ? percent.format(value)
                      : key === 'userEngagementDuration'
                        ? formatDuration(Math.round(value))
                        : number.format(value)}
                </dd>
                <dd className="text-xs leading-relaxed text-muted-foreground">{definition}</dd>
              </div>
            );
          })}
        </dl>
        <p className="mt-4 text-xs text-muted-foreground">
          {report.timeZone && `Google property time zone ${report.timeZone}. `}
          Retrieved {new Date(report.fetchedAt).toLocaleString()}.
        </p>
        {!report.totals && (
          <p className="mt-3 text-sm text-muted-foreground">
            Google returned no totals for this host and range. Check the linked property and
            tracking hostname.
          </p>
        )}
        {report.limitedByGoogle && (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            Google flagged sampling, thresholding or grouped rows in this report. Totals and
            breakdowns may differ.
          </p>
        )}
      </div>
      {report.daily.length > 0 && (
        <section className={section}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold">Daily traffic</h3>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                aria-pressed={series === 'sessions'}
                onClick={() => setSeries('sessions')}
              >
                Sessions
              </Button>
              <Button
                size="sm"
                variant="outline"
                aria-pressed={series === 'pageviews'}
                onClick={() => setSeries('pageviews')}
              >
                Page views
              </Button>
            </div>
          </div>
          <TimeseriesChart
            bare
            isLoading={false}
            metric={series}
            data={report.daily.map(({ date, sessions, views }) => ({
              date,
              sessions,
              pageviews: views,
            }))}
          />
        </section>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Group title="Sessions by channel" rows={report.channels} />
        <Group title="Sessions by device" rows={report.devices} />
      </div>
    </>
  );
}

export default function Ga4Panel({
  siteId,
  domain,
  callback,
}: {
  siteId: string;
  domain: string;
  callback?: 'select' | 'denied' | 'error';
}): ReactElement {
  const queryClient = useQueryClient();
  const baseKey = ['ga4', siteId];
  const statusKey = [...baseKey, 'status'];
  const [range, setRange] = useState(defaultRange);
  const [draft, setDraft] = useState(range);
  const [comparing, setComparing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState('');
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [message, setMessage] = useState(
    callback === 'denied'
      ? 'Google access was declined.'
      : callback === 'error'
        ? 'The Google connection did not finish. Try again.'
        : ''
  );
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => ga4Api.status(siteId),
    retry: false,
  });
  const state = status.data?.enabled ? status.data.state : undefined;
  const linked = status.data?.enabled && status.data.state === 'linked' ? status.data : null;
  const showComparison = Boolean(linked?.comparisonAvailable && comparing);
  const pickerOpen = state === 'select-property' || (state === 'linked' && picking);
  const properties = useInfiniteQuery({
    queryKey: [...baseKey, 'properties'],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => ga4Api.properties(siteId, pageParam),
    getNextPageParam: page => page.nextPage,
    enabled: pickerOpen,
    staleTime: 120_000,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const report = useQuery({
    queryKey: [...baseKey, 'report', linked?.propertyId, linked?.linkedAt, domain, range],
    queryFn: () => ga4Api.report(siteId, range),
    enabled: Boolean(linked && !picking),
    staleTime: 120_000,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const connect = useMutation({
    mutationFn: () => ga4Api.connect(siteId),
    onSuccess: ({ authorizationUrl }) => window.location.assign(authorizationUrl),
  });
  const link = useMutation({
    mutationFn: () => ga4Api.link(siteId, selected),
    onSuccess: async () => {
      queryClient.removeQueries({ queryKey: [...baseKey, 'report'] });
      await queryClient.invalidateQueries({ queryKey: statusKey });
      setSelected('');
      setPicking(false);
      setMessage('');
    },
  });
  const disconnect = useMutation({
    mutationFn: () => ga4Api.disconnect(siteId),
    onSuccess: async () => {
      await queryClient.cancelQueries({ queryKey: baseKey });
      queryClient.removeQueries({ queryKey: [...baseKey, 'report'] });
      queryClient.removeQueries({ queryKey: [...baseKey, 'properties'] });
      await queryClient.invalidateQueries({ queryKey: statusKey });
      setSelected('');
      setPicking(false);
      setConfirmDisconnect(false);
      setComparing(false);
      setMessage('Google Analytics disconnected for this site.');
    },
  });
  const error = status.error || connect.error || link.error || disconnect.error;
  const choices = Array.from(
    new Map(
      properties.data?.pages.flatMap(page =>
        page.properties.map(item => [item.id, item] as const)
      ) ?? []
    ).values()
  );

  return (
    <main className="mx-auto grid max-w-6xl gap-4 px-4 py-4 sm:px-6">
      <section className={section}>
        <h1 className="text-xl font-semibold">Google Analytics 4</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Read-only reports for <strong>{domain}</strong>. Google figures stay in this tab, separate
          from Traks history.
        </p>
        {message && (
          <p role="status" className="mt-3 text-sm">
            {message}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-sm">
            {errorMessage(error)}
          </p>
        )}
        {status.isLoading && <p className="mt-3 text-sm">Checking the Google connection…</p>}
        {status.data?.enabled === false && (
          <p className="mt-3 text-sm">Google Analytics is unavailable for this site.</p>
        )}
        {(state === 'disconnected' || state === 'reconnect') && (
          <Button className="mt-4" isLoading={connect.isPending} onClick={() => connect.mutate()}>
            {state === 'reconnect' ? 'Reconnect Google' : 'Connect Google'}
          </Button>
        )}
        {state === 'another-owner' && (
          <p className="mt-3 text-sm">
            Another workspace owner connected Google. Only that owner can see these reports.
          </p>
        )}
        {linked && (
          <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <p className="min-w-0 break-words">
              <strong>{linked.propertyName}</strong> · {linked.propertyId}
            </p>
            <Button
              size="sm"
              variant="outline"
              aria-expanded={picking}
              onClick={() => {
                setSelected('');
                setPicking(!picking);
              }}
            >
              {picking ? 'Cancel change' : 'Change property'}
            </Button>
          </div>
        )}
        {pickerOpen && (
          <form
            className="mt-4 max-w-xl space-y-3"
            onSubmit={event => {
              event.preventDefault();
              if (selected) link.mutate();
            }}
          >
            <label htmlFor="ga4-property" className="block text-sm font-medium">
              GA4 property for {domain}
            </label>
            <select
              id="ga4-property"
              className={selectClass}
              value={selected}
              onChange={event => setSelected(event.target.value)}
              disabled={properties.isLoading}
            >
              <option value="">
                {properties.isLoading ? 'Loading Google properties…' : 'Select a property'}
              </option>
              {choices.map(item => (
                <option key={item.id} value={item.id}>
                  {item.account} · {item.name} ({item.id})
                </option>
              ))}
            </select>
            {!choices.length && !properties.isFetching && !properties.isError && (
              <p className="text-sm">No properties on the pages loaded so far.</p>
            )}
            {properties.isError && (
              <div className="space-y-2">
                <p role="alert" className="text-sm">
                  {errorMessage(properties.error)}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    void status.refetch();
                    void properties.refetch();
                  }}
                >
                  Check connection
                </Button>
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={!selected} isLoading={link.isPending}>
                Link property
              </Button>
              {properties.hasNextPage && (
                <Button
                  type="button"
                  variant="outline"
                  isLoading={properties.isFetchingNextPage}
                  onClick={() => {
                    void properties.fetchNextPage();
                  }}
                >
                  Load more properties
                </Button>
              )}
            </div>
          </form>
        )}
        {state && state !== 'disconnected' && (
          <div className="mt-4">
            {confirmDisconnect ? (
              <div className="space-y-2">
                <p className="text-sm">
                  Remove this site’s link and stored Google access? Traks history stays available.
                </p>
                {state !== 'another-owner' && (
                  <p className="text-xs text-muted-foreground">
                    To revoke access for all sites linked through your Google account, use{' '}
                    <a
                      href="https://myaccount.google.com/connections"
                      target="_blank"
                      rel="noreferrer"
                      className="underline"
                    >
                      Google account connections
                    </a>
                    .
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    isLoading={disconnect.isPending}
                    onClick={() => disconnect.mutate()}
                  >
                    Remove connection
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDisconnect(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button size="sm" variant="ghost" onClick={() => setConfirmDisconnect(true)}>
                Disconnect Google for this site
              </Button>
            )}
          </div>
        )}
      </section>
      {linked && !picking && (
        <>
          <form
            className={`${section} flex flex-wrap items-end gap-3`}
            onSubmit={event => {
              event.preventDefault();
              setRange(draft);
            }}
          >
            <label className="min-w-0 text-sm font-medium">
              From
              <Input
                className="mt-1"
                type="date"
                required
                min="2020-01-01"
                max={draft.to}
                value={draft.from}
                onChange={event => setDraft({ ...draft, from: event.target.value })}
              />
            </label>
            <label className="min-w-0 text-sm font-medium">
              To
              <Input
                className="mt-1"
                type="date"
                required
                min={draft.from}
                max={formatDay(new Date())}
                value={draft.to}
                onChange={event => setDraft({ ...draft, to: event.target.value })}
              />
            </label>
            <Button type="submit" disabled={draft.from === range.from && draft.to === range.to}>
              Apply dates
            </Button>
            {linked.comparisonAvailable && (
              <Button
                type="button"
                variant={showComparison ? 'outline' : 'ghost'}
                aria-pressed={showComparison}
                onClick={() => setComparing(!comparing)}
              >
                Compare with Traks
              </Button>
            )}
          </form>
          {report.isFetching && !report.data && (
            <p role="status" className="text-sm">
              Loading Google Analytics report…
            </p>
          )}
          {report.isError && (
            <div className={section}>
              <p role="alert" className="mb-3 text-sm">
                {errorMessage(report.error)}
              </p>
              <Button
                variant="outline"
                onClick={async () => {
                  const result = await status.refetch();
                  if (result.data?.enabled && result.data.state === 'linked') void report.refetch();
                }}
              >
                Check connection and retry
              </Button>
            </div>
          )}
          {showComparison ? (
            <Suspense fallback={<p role="status">Loading comparison…</p>}>
              <Ga4Comparison
                siteId={siteId}
                hostname={domain}
                range={range}
                report={report.isError ? undefined : report.data}
                googleError={report.isError}
                googleLoading={report.isLoading}
              />
            </Suspense>
          ) : (
            report.data && !report.isError && <Report report={report.data} />
          )}
        </>
      )}
    </main>
  );
}
