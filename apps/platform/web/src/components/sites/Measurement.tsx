import { useState, type FormEvent, type ReactElement } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  MEASUREMENT_CONVERSIONS,
  MEASUREMENT_COOKIE_DAYS,
  measurementRulesSchema,
  measurementSnippet,
  type MeasurementConfig,
  type MeasurementConversion,
  type MeasurementRules,
  type MeasurementMode,
} from '@traks/shared';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useCollectUrl } from '@/lib/config';

export function modeName(mode: MeasurementMode): string {
  return mode === 'cookie' ? 'With consented cookies' : 'Private · no cookies';
}

const control =
  'block w-full rounded-lg border border-border bg-white px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2';

function Code({ code, label }: { code: string; label: string }): ReactElement {
  const [message, setMessage] = useState('');
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{label}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setMessage('Copied');
            } catch {
              setMessage('Select the code to copy it manually');
            }
          }}
        >
          Copy
        </Button>
      </div>
      <pre
        aria-label={label}
        className="whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs select-all"
      >
        {code}
      </pre>
      <p className="text-sm text-muted-foreground" role="status">
        {message}
      </p>
    </div>
  );
}

export function MeasurementInstall({
  siteId,
  siteKey,
  config,
  received,
  checking = false,
  onCheck,
}: {
  siteId: string;
  siteKey: string;
  config: MeasurementConfig;
  received?: boolean;
  checking?: boolean;
  onCheck: () => void;
}): ReactElement {
  const collectUrl = useCollectUrl();
  const [builtInConsent, setBuiltInConsent] = useState(false);
  return (
    <ol className="list-decimal space-y-4 pl-5 text-sm">
      <li>
        <strong>Confirm the mode and allowed pages</strong>
        <p className="mt-1 break-words text-muted-foreground">
          {modeName(config.mode)} · {config.hosts.join(', ')}
        </p>
        <p className="break-words text-muted-foreground">
          {config.pages.join(', ') || '404 template only'}
        </p>
      </li>
      <li className="space-y-2">
        <strong>Copy the code</strong>
        <p className="text-muted-foreground">
          Add the tag to allowed public pages, replacing any previous tracker tag. If you use a
          Content Security Policy, allow the collector origin in script-src and connect-src.
        </p>
        {config.mode === 'cookie' && (
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={builtInConsent}
              onChange={event => setBuiltInConsent(event.target.checked)}
            />
            <span>
              Use the built-in consent banner
              <span className="block text-muted-foreground">
                Select this if you do not already manage analytics consent on your site.
              </span>
            </span>
          </label>
        )}
        {collectUrl ? (
          <Code
            label="Public pages"
            code={measurementSnippet(siteKey, collectUrl, siteId, config, false, builtInConsent)}
          />
        ) : (
          <p className="text-muted-foreground">Loading your collector address…</p>
        )}
        {collectUrl && (
          <details>
            <summary className="cursor-pointer rounded py-1 font-medium">404 template code</summary>
            <p className="py-2 text-muted-foreground">
              Use this tag only in the public 404 template, in place of the public pages tag.
            </p>
            <Code
              label="Public 404 template"
              code={measurementSnippet(siteKey, collectUrl, siteId, config, true, builtInConsent)}
            />
          </details>
        )}
        {config.mode === 'cookie' && !builtInConsent && (
          <details open>
            <summary className="cursor-pointer rounded py-1 font-medium">
              Connect your consent banner
            </summary>
            <p className="py-2 text-muted-foreground">
              In your consent manager, listen for <code>traks:ready</code> and send the current
              analytics choice. Send it again on changes. Use your manager’s actual expiry time in
              milliseconds.
            </p>
            <Code
              label="Consent granted"
              code={`window.dispatchEvent(new CustomEvent('traks:consent', { detail: { granted: true, expiresAt: consentExpiryInMilliseconds } }));`}
            />
            <Code
              label="Consent denied or withdrawn"
              code={`window.dispatchEvent(new CustomEvent('traks:consent', { detail: { granted: false } }));`}
            />
          </details>
        )}
        {config.mode === 'cookie' && !!config.conversions?.length && (
          <details>
            <summary className="cursor-pointer rounded py-1 font-medium">
              Connect a conversion
            </summary>
            <p className="py-2 text-muted-foreground">
              Send a configured name after the action succeeds on an allowed public page. The code
              only accepts the name.
            </p>
            {config.conversions.map(name => (
              <Code
                key={name}
                label={MEASUREMENT_CONVERSIONS[name]}
                code={`window.dispatchEvent(new CustomEvent('traks:conversion', { detail: { name: '${name}' } }));`}
              />
            ))}
          </details>
        )}
        <details>
          <summary className="cursor-pointer rounded py-1 font-medium">
            Single-page app navigation
          </summary>
          <p className="py-2 text-muted-foreground">
            After each public navigation, dispatch <code>traks:page</code>. Set{' '}
            <code>notFound</code> to true only for the public 404 view.
          </p>
          <Code
            label="Navigation"
            code={`window.dispatchEvent(new CustomEvent('traks:page', { detail: { notFound: false } }));`}
          />
        </details>
      </li>
      <li className="space-y-2">
        <strong>Check receipt</strong>
        <p className="text-muted-foreground">
          Open an allowed public page
          {config.mode === 'cookie' ? ' and grant analytics consent' : ''}. Then check for a
          recorded view.
        </p>
        <Button type="button" variant="outline" size="sm" isLoading={checking} onClick={onCheck}>
          Check receipt
        </Button>
        <p className="text-sm text-muted-foreground" role="status">
          {received === true
            ? 'Traffic recorded for this configuration.'
            : received === false
              ? 'Waiting for the first recorded view.'
              : 'Receipt has not been checked.'}
        </p>
      </li>
    </ol>
  );
}

export function MeasurementSettings({
  siteId,
  domain,
  revision,
  config,
  onSave,
}: {
  siteId: string;
  domain: string;
  revision: number;
  config: MeasurementConfig | null;
  onSave?: () => void;
}): ReactElement {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<MeasurementMode>(config?.mode ?? 'private');
  const [hosts, setHosts] = useState(config?.hosts.join('\n') ?? domain);
  const [pages, setPages] = useState(config?.pages.join('\n') ?? '/');
  const [conversions, setConversions] = useState<MeasurementConversion[]>(
    config?.conversions ?? []
  );
  const [approved, setApproved] = useState(false);
  const [error, setError] = useState('');
  const mutation = useMutation({
    mutationFn: (rules: MeasurementRules) =>
      api.updateMeasurement(siteId, { ...rules, mode, expectedRevision: revision }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['site', siteId] }),
        queryClient.invalidateQueries({ queryKey: ['sites'] }),
        queryClient.invalidateQueries({ queryKey: ['measurement', siteId] }),
      ]);
      onSave?.();
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    const lines = (value: string): string[] => value.split(/\s+/).filter(Boolean);
    const rules = measurementRulesSchema.safeParse({
      hosts: lines(hosts),
      pages: lines(pages),
      conversions: mode === 'cookie' ? conversions : undefined,
    });
    if (!rules.success) {
      setError(rules.error.issues[0]?.message ?? 'Check the allowed hosts and pages.');
      return;
    }
    if (rules.data.conversions?.length && !rules.data.pages.length) {
      setError('To track a conversion, allow at least one public page.');
      return;
    }
    if (!approved) {
      setError('Confirm the allowed pages are public and you can update the tracker.');
      return;
    }
    setError('');
    mutation.mutate(rules.data);
  };
  return (
    <form className="space-y-4" onSubmit={submit}>
      <label className="block space-y-1 text-sm font-medium">
        <span>Measurement mode</span>
        <select
          className={control}
          value={mode}
          onChange={event => {
            setMode(event.target.value === 'cookie' ? 'cookie' : 'private');
            setApproved(false);
          }}
        >
          <option value="private">Private · no cookies</option>
          <option value="cookie">With consented cookies</option>
        </select>
      </label>
      <p className="text-sm text-muted-foreground">
        {mode === 'private'
          ? 'Counts page views and 404s without browser storage or a visitor identifier.'
          : `Measures consenting browsers, visits, active time and selected conversions. The site-only cookie lasts up to ${MEASUREMENT_COOKIE_DAYS} days.`}
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block space-y-1 text-sm font-medium">
          <span>Allowed hostnames</span>
          <textarea
            className={control}
            rows={3}
            value={hosts}
            onChange={event => {
              setHosts(event.target.value);
              setApproved(false);
            }}
          />
        </label>
        <label className="block space-y-1 text-sm font-medium">
          <span>Allowed public pages</span>
          <textarea
            className={control}
            rows={3}
            value={pages}
            onChange={event => {
              setPages(event.target.value);
              setApproved(false);
            }}
          />
        </label>
      </div>
      <p className="text-sm text-muted-foreground">
        Enter one exact hostname or fixed public path per line. The 404 template always reports as
        /404.
      </p>
      {mode === 'cookie' && (
        <fieldset className="space-y-2 text-sm">
          <legend className="font-medium">Conversions to count (optional)</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(MEASUREMENT_CONVERSIONS) as MeasurementConversion[]).map(name => (
              <label key={name} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={conversions.includes(name)}
                  onChange={event => {
                    setConversions(list =>
                      event.target.checked ? [...list, name] : list.filter(item => item !== name)
                    );
                    setApproved(false);
                  }}
                />
                {MEASUREMENT_CONVERSIONS[name]}
              </label>
            ))}
          </div>
          <p className="text-muted-foreground">Each selection gets its own integration code.</p>
        </fieldset>
      )}
      <label className="flex items-start gap-2 rounded-lg text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={approved}
          onChange={event => setApproved(event.target.checked)}
        />
        <span>
          These are public pages. Saving starts a new measurement history and replaces the previous
          tracking code.
          {mode === 'cookie' && ' I will set up analytics consent when installing the tracker.'}
        </span>
      </label>
      {(error || mutation.error) && (
        <p className="text-sm text-destructive" role="alert">
          {error || mutation.error?.message}
        </p>
      )}
      <Button type="submit" isLoading={mutation.isPending}>
        {config ? 'Save measurement settings' : 'Switch measurement'}
      </Button>
    </form>
  );
}
