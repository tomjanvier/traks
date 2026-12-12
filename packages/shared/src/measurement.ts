import { z } from 'zod';
import { domainError } from './validation';

export const measurementModeSchema = z.enum(['private', 'cookie']);
export type MeasurementMode = z.infer<typeof measurementModeSchema>;
export const MEASUREMENT_COOKIE_DAYS = 30;
export const MEASUREMENT_COOKIE_SECONDS = MEASUREMENT_COOKIE_DAYS * 86_400;
export const NOT_FOUND_PAGE = '/404';
export const SESSION_IDLE_SECONDS = 30 * 60;
export const ACTIVE_SAMPLE_SECONDS = 10;
export const MEASUREMENT_CONVERSIONS = {
  signup: 'Sign-up',
  purchase: 'Purchase',
  booking: 'Booking',
  download: 'Download completed',
  contact: 'Contact completed',
  subscribe: 'Subscription',
} as const;
const conversionName = z.enum([
  'signup',
  'purchase',
  'booking',
  'download',
  'contact',
  'subscribe',
]);
export type MeasurementConversion = z.infer<typeof conversionName>;
const sourceCategory = z.enum(['direct', 'internal', 'search', 'social', 'other']);
export type MeasurementSource = z.infer<typeof sourceCategory>;

const privateSegments =
  /^(account|admin|api|app|auth|callback|dashboard|login|logout|oauth|portal|private|profile|settings|users?)$/;
const publicPage = z
  .string()
  .max(100)
  .refine(
    path =>
      path === '/' ||
      (path !== NOT_FOUND_PAGE &&
        /^\/[a-z][a-z-]*(?:\/[a-z][a-z-]*)*$/.test(path) &&
        !path.split('/').some(part => privateSegments.test(part))),
    'Use a fixed public path, such as / or /about'
  );

export const measurementRulesSchema = z.object({
  hosts: z
    .array(z.string().refine(host => domainError(host) === null, 'Use an exact hostname'))
    .min(1)
    .max(10)
    .refine(hosts => new Set(hosts).size === hosts.length, 'Duplicate hostname'),
  pages: z
    .array(publicPage)
    .max(25)
    .refine(pages => new Set(pages).size === pages.length, 'Duplicate page'),
  conversions: z
    .array(conversionName)
    .refine(list => list.length === new Set(list).size, 'Duplicate conversion')
    .optional(),
});
export type MeasurementRules = z.infer<typeof measurementRulesSchema>;

export const measurementUpdateSchema = measurementRulesSchema
  .extend({
    mode: measurementModeSchema,
    expectedRevision: z.number().int().min(0).max(2_000_000_000),
  })
  .strict()
  .refine(
    ({ mode, conversions, pages }) => !conversions?.length || (mode === 'cookie' && pages.length),
    {
      message: 'Conversions need consented cookies and an allowed public page',
      path: ['conversions'],
    }
  );

const envelope = {
  site: z.string().regex(/^pb_live_[a-z0-9]{1,64}$/),
  revision: z.number().int().positive().max(2_000_000_001),
  // Only a position in the public page list crosses the wire. -1 is a 404.
  page: z.number().int().min(-1).max(24),
};
const cookiePage = {
  ...envelope,
  mode: z.literal('cookie'),
  page: z.number().int().min(0).max(24),
  browser: z.string().regex(/^[a-f0-9]{32}$/),
};

export const measurementEventSchema = z.union([
  z.object({ ...envelope, mode: z.literal('private') }).strict(),
  z
    .object({
      ...cookiePage,
      kind: z.literal('view').optional(),
      source: sourceCategory.optional(),
    })
    .strict(),
  z.object({ ...cookiePage, kind: z.literal('activity') }).strict(),
  z.object({ ...cookiePage, kind: z.literal('conversion'), event: conversionName }).strict(),
  z.object({ ...envelope, mode: z.literal('cookie'), page: z.literal(-1) }).strict(),
]);

export interface MeasurementRevision {
  revision: number;
  mode: MeasurementMode;
  changedAt: string;
}

export interface MeasurementConfig extends MeasurementRevision, MeasurementRules {}

export interface MeasurementOverview {
  mode: MeasurementMode;
  pageviews: number;
  notFound: number;
  browsers?: number;
  consented?: {
    sessions: number;
    returningBrowsers: number;
    engagedSessions: number;
    averageActiveSeconds: number | null;
    convertedSessions: number;
    entrancePages: MeasurementBreakdown[];
    sources: MeasurementBreakdown[];
    devices: MeasurementBreakdown[];
    browserFamilies: MeasurementBreakdown[];
    conversions: MeasurementBreakdown[];
  };
  pages: { page: string; views: number }[];
  days: { day: string; pageviews: number; notFound: number }[];
}

export interface MeasurementBreakdown {
  label: string;
  count: number;
}

export function measurementFirstDay(days: number, now = new Date()): string {
  return new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
}

function htmlAttribute(value: string): string {
  return value.replace(
    /[&<>"']/g,
    char =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char]!
  );
}

export function measurementSnippet(
  key: string,
  collectUrl: string,
  siteId: string,
  config: MeasurementConfig,
  notFound = false,
  builtInConsent = false
): string {
  const { revision, mode, hosts, pages, conversions } = config;
  const settings = htmlAttribute(
    JSON.stringify({ site: key, siteId, revision, mode, hosts, pages, conversions })
  );
  const script = mode === 'cookie' && builtInConsent ? '/measure-consent-v1.js' : '/measure-v1.js';
  const src = htmlAttribute(new URL(script, collectUrl).href);
  return `<script src="${src}" defer crossorigin="anonymous" referrerpolicy="no-referrer" data-traks="${settings}"${notFound ? ' data-404' : ''}></script>`;
}
