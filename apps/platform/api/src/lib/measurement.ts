import { and, count, desc, eq, gte, lte, sql } from 'drizzle-orm';
import {
  ACTIVE_SAMPLE_SECONDS,
  MEASUREMENT_COOKIE_DAYS,
  NOT_FOUND_PAGE,
  measurementFirstDay,
  type MeasurementConfig,
  type MeasurementOverview,
} from '@traks/shared';
import {
  measurementBrowsers,
  measurementConversions,
  measurementRevisions,
  measurementSessions,
  measurementViews,
} from '../db/schema';
import type { Variables } from '../types';

type Database = NonNullable<Variables['db']>;

export function measurementConfiguration(
  row: typeof measurementRevisions.$inferSelect
): MeasurementConfig {
  return {
    revision: row.revision,
    mode: row.mode,
    changedAt: row.changedAt.toISOString(),
    ...row.rules,
  };
}

export async function readMeasurementOverview(
  db: Database,
  siteId: string,
  config: MeasurementConfig,
  days: number,
  through?: Date
): Promise<MeasurementOverview> {
  const now = new Date();
  const last = through ?? now;
  const start = [measurementFirstDay(days, last), config.changedAt.slice(0, 10)].sort()[1];
  const end = measurementFirstDay(1, last);
  const views = await db
    .select({
      day: measurementViews.day,
      page: measurementViews.page,
      views: measurementViews.views,
    })
    .from(measurementViews)
    .where(
      and(
        eq(measurementViews.siteId, siteId),
        eq(measurementViews.revision, config.revision),
        gte(measurementViews.day, start),
        lte(measurementViews.day, end)
      )
    );

  const dates = new Map<string, { day: string; pageviews: number; notFound: number }>();
  for (let offset = days; offset >= 1; offset--) {
    const day = measurementFirstDay(offset, last);
    if (day < start) continue;
    dates.set(day, { day, pageviews: 0, notFound: 0 });
  }
  const pages = new Map<string, number>();
  let pageviews = 0;
  let notFound = 0;
  for (const row of views) {
    const day = dates.get(row.day);
    if (!day) continue;
    if (row.page === NOT_FOUND_PAGE) {
      notFound += row.views;
      day.notFound += row.views;
    } else {
      pageviews += row.views;
      day.pageviews += row.views;
      pages.set(row.page, (pages.get(row.page) ?? 0) + row.views);
    }
  }

  const overview: MeasurementOverview = {
    mode: config.mode,
    pageviews,
    notFound,
    pages: [...pages]
      .map(([page, views]) => ({ page, views }))
      .sort((a, b) => b.views - a.views || a.page.localeCompare(b.page)),
    days: [...dates.values()],
  };
  if (config.mode === 'cookie' && start >= measurementFirstDay(MEASUREMENT_COOKIE_DAYS, now)) {
    const browserCount = db
      .select({
        browsers: sql<number>`count(distinct ${measurementBrowsers.browser})`,
      })
      .from(measurementBrowsers)
      .where(
        and(
          eq(measurementBrowsers.siteId, siteId),
          eq(measurementBrowsers.revision, config.revision),
          gte(measurementBrowsers.day, start),
          lte(measurementBrowsers.day, end)
        )
      );
    const sessions = measurementSessions;
    const sessionRange = and(
      eq(sessions.siteId, siteId),
      eq(sessions.revision, config.revision),
      gte(sessions.day, start),
      lte(sessions.day, end)
    );
    const breakdown = (dimension: (typeof sessions)['entrance' | 'source' | 'device' | 'family']) =>
      db
        .select({ label: dimension, count: count() })
        .from(sessions)
        .where(sessionRange)
        .groupBy(dimension)
        .orderBy(desc(count()), dimension);
    const conversions = measurementConversions;
    const occurrences = sql<number>`sum(${conversions.count})`.mapWith(Number);
    const [[browserResult], [total], entrancePages, sources, devices, browserFamilies, keyEvents] =
      await db.batch([
        browserCount,
        db
          .select({
            sessions: count(),
            returningBrowsers:
              sql<number>`count(distinct case when ${sessions.returning} = 1 then ${sessions.browser} end)`.mapWith(
                Number
              ),
            engagedSessions:
              sql<number>`count(case when ${sessions.activeSeconds} >= ${ACTIVE_SAMPLE_SECONDS} or ${sessions.pageviews} >= 2 or ${sessions.converted} = 1 then 1 end)`.mapWith(
                Number
              ),
            averageActiveSeconds: sql<number | null>`round(avg(${sessions.activeSeconds}))`,
            convertedSessions: sql<number>`coalesce(sum(${sessions.converted}), 0)`.mapWith(Number),
          })
          .from(sessions)
          .where(sessionRange),
        breakdown(sessions.entrance),
        breakdown(sessions.source),
        breakdown(sessions.device),
        breakdown(sessions.family),
        db
          .select({ label: conversions.event, count: occurrences })
          .from(conversions)
          .where(
            and(
              eq(conversions.siteId, siteId),
              eq(conversions.revision, config.revision),
              gte(conversions.day, start),
              lte(conversions.day, end)
            )
          )
          .groupBy(conversions.event)
          .orderBy(desc(occurrences), conversions.event),
      ]);
    overview.browsers = Number(browserResult.browsers);
    overview.consented = {
      ...total,
      entrancePages,
      sources,
      devices,
      browserFamilies,
      conversions: keyEvents,
    };
  }
  return overview;
}
