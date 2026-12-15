import { Info } from 'lucide-react';
import type { ReactElement } from 'react';

/**
 * A quiet explainer between the chart and the breakdowns. It does two jobs:
 * - When the period measured no audience, it says so plainly and names the
 *   most common causes (consent, browser protections) instead of leaving a
 *   wall of zeros that reads like a broken tool.
 * - It documents how the audience metrics are actually computed, so a
 *   "visitor" is never mistaken for a person.
 */
export function CollectionSummary({
  empty,
  sawFilteredTraffic,
  onShowInstallation,
}: {
  /** The period measured zero audience pageviews. */
  empty: boolean;
  /** The period did record traffic classified as automated. */
  sawFilteredTraffic: boolean;
  onShowInstallation: () => void;
}): ReactElement {
  return (
    <aside className="rounded-xl border border-[#eaecf0] bg-white px-4 py-3.5 text-sm text-[#101828] sm:px-5">
      {empty && (
        <div className="flex items-start gap-2.5">
          <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold">No audience pageviews measured for this period</p>
            <p className="mt-1 leading-relaxed text-[#475467]">
              {sawFilteredTraffic
                ? 'The collector did receive traffic classified as automated or from hosting networks. See the Bots panel below.'
                : 'Only pages measured by your installed tracker appear here. Consent settings and browser protections can affect coverage.'}
            </p>
          </div>
        </div>
      )}
      <details className={empty ? 'mt-2.5 pl-[26px]' : undefined}>
        <summary className="w-fit cursor-pointer rounded py-1 font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
          How audience is measured
        </summary>
        <p className="mt-1 leading-relaxed text-[#475467]">
          Visitors are estimated from recorded traffic. Browsers with the same network address and
          browser signature can count as one visitor on a given day. Sessions group recorded
          activity, and pageviews count the measured page loads and navigations.
        </p>
        {empty && (
          <button
            type="button"
            onClick={onShowInstallation}
            className="mt-2 min-h-9 rounded font-semibold underline underline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            View installation
          </button>
        )}
      </details>
    </aside>
  );
}
