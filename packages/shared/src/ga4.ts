export type Ga4Status =
  | { enabled: false }
  | { enabled: true; state: 'disconnected' | 'another-owner' | 'select-property' | 'reconnect' }
  | {
      enabled: true;
      state: 'linked';
      propertyId: string;
      propertyName: string;
      linkedAt: number;
      comparisonAvailable?: boolean;
    };

export type Ga4Property = { id: string; name: string; account: string };

export const GA4_METRICS = {
  activeUsers: ['Active users', 'Distinct users Google Analytics considers active in the range.'],
  sessions: ['Sessions', 'Sessions that began, as counted by Google Analytics.'],
  screenPageViews: [
    'Page views',
    'Views Google counted for the selected web hostname, including repeats.',
  ],
  engagedSessions: [
    'Engaged sessions',
    'Sessions that passed the property’s engagement time threshold, had a key event, or had at least two page or screen views.',
  ],
  engagementRate: ['Engagement rate', 'Engaged sessions divided by sessions.'],
  userEngagementDuration: [
    'Engagement time',
    'Total seconds the site was in focus, as measured by Google.',
  ],
  keyEvents: ['Key events', 'Occurrences of events marked as key events in the GA4 property.'],
} as const;

export type Ga4Report = {
  source: 'ga4';
  from: string;
  to: string;
  hostname: string;
  timeZone: string | null;
  fetchedAt: number;
  limitedByGoogle: boolean;
  totals: Record<keyof typeof GA4_METRICS, number> | null;
  quality: { totals: Ga4ReportQuality; daily: Ga4ReportQuality };
  daily: { date: string; sessions: number; views: number }[];
  channels: { label: string; sessions: number }[];
  devices: { label: string; sessions: number }[];
};

export type Ga4ReportQuality = {
  thresholded: boolean;
  incomplete: boolean;
  timeZone: string | null;
};

export type TraksComparison = {
  source: 'traks';
  from: string;
  to: string;
  hostname: string;
  timeZone: 'UTC';
} & (
  | { unavailable: 'legacy' | 'open-days' | 'revision-boundary' | 'multiple-hosts' | 'no-traffic' }
  | {
      views: number;
      daily: { date: string; views: number }[];
      audience:
        | { unavailable: 'private' | 'retention' | 'no-consent-data' }
        | { sessions: number | null; browsers: number };
    }
);
