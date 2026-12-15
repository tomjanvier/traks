import { useEffect, useState, type ReactElement } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * GA4 server-side forwarding settings (Measurement Protocol).
 *
 * When enabled, the collector replays consented events (cs=1, set only by
 * consent-gated snippets) to the site's GA4 property from the server, so
 * Google's numbers keep flowing even when a visitor's blocker kills
 * gtag.js. The API secret is write-only: after saving, the form keeps a
 * placeholder rather than showing it.
 */
export function Ga4ForwardingCard({ siteId }: { siteId: string }): ReactElement {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ['ga4-forwarding', siteId],
    queryFn: () => api.getGa4Forwarding(siteId),
  });
  const [enabled, setEnabled] = useState(false);
  const [measurementId, setMeasurementId] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (data) {
      setEnabled(Boolean(data.enabled));
      setMeasurementId(data.measurementId || '');
    }
  }, [data]);

  const save = useMutation({
    mutationFn: async () => {
      if (!/^G-[A-Z0-9]{4,12}$/.test(measurementId.trim())) {
        throw new Error('Use a GA4 measurement id, like G-ABC123DEFG');
      }
      if (apiSecret.trim().length < 16) {
        throw new Error(
          'Paste the API secret from GA4 (Admin, Data streams, Measurement Protocol)'
        );
      }
      return api.updateGa4Forwarding(siteId, {
        enabled,
        measurementId: measurementId.trim(),
        apiSecret: apiSecret.trim(),
      });
    },
    onSuccess: () => {
      setError('');
      setSaved(true);
      setApiSecret('');
      queryClient.invalidateQueries({ queryKey: ['ga4-forwarding', siteId] });
    },
    onError: (err: Error) => {
      setSaved(false);
      setError(err.message);
    },
  });

  return (
    <section className="rounded-[20px] bg-white p-5 shadow-float sm:p-6">
      <h3 className="font-semibold">Google Analytics server-side</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        Replay consented visits to GA4 from the collector, even when a visitor&rsquo;s blocker
        disables gtag.js. Only events a consent-gated snippet marked are forwarded.
      </p>
      <div className="mt-4 grid gap-3">
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={enabled}
            onChange={event => {
              setEnabled(event.target.checked);
              setSaved(false);
            }}
          />
          Forward consented events
        </label>
        <Input
          placeholder="G-XXXXXXXXXX"
          value={measurementId}
          onChange={event => {
            setMeasurementId(event.target.value);
            setSaved(false);
          }}
          aria-label="GA4 measurement id"
        />
        <Input
          type="password"
          placeholder={data ? 'API secret (paste to replace)' : 'API secret'}
          value={apiSecret}
          onChange={event => {
            setApiSecret(event.target.value);
            setSaved(false);
          }}
          aria-label="GA4 API secret"
        />
        <div className="flex items-center gap-3">
          <Button onClick={() => save.mutate()} disabled={save.isPending}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
          {saved && <span className="text-sm text-muted-foreground">Saved.</span>}
          {error && <span className="text-sm text-red-600">{error}</span>}
        </div>
      </div>
    </section>
  );
}
