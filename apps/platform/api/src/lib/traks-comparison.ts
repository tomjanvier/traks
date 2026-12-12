import { and, desc, count, eq, gte, lte, sql } from 'drizzle-orm';
import {
  MEASUREMENT_COOKIE_DAYS,
  NOT_FOUND_PAGE,
  measurementFirstDay,
  type TraksComparison,
} from '@traks/shared';
import {
  measurementBrowsers,
  measurementRevisions,
  measurementSessions,
  measurementViews,
} from '../db/schema';
import type { Variables } from '../types';

export async function readTraksComparison(
  db: NonNullable<Variables['db']>,
  siteId: string,
  hostname: string,
  from: string,
  to: string,
  now = new Date()
): Promise<TraksComparison> {
  const scope = { source: 'traks', hostname, from, to, timeZone: 'UTC' } as const;
  if (to >= measurementFirstDay(1, now)) return { ...scope, unavailable: 'open-days' };

  const revisions = await db
    .select()
    .from(measurementRevisions)
    .where(eq(measurementRevisions.siteId, siteId))
    .orderBy(desc(measurementRevisions.revision));
  if (!revisions.length) return { ...scope, unavailable: 'legacy' };

  const start = Date.parse(from);
  const end = Date.parse(to) + 86_400_000;
  const config = revisions.find(row => row.changedAt.getTime() <= start);
  if (
    !config ||
    revisions.some(row => row.changedAt.getTime() > start && row.changedAt.getTime() < end)
  ) {
    return { ...scope, unavailable: 'revision-boundary' };
  }
  // Existing measurements store a site and revision, with no hostname dimension.
  if (config.rules.hosts.length !== 1 || config.rules.hosts[0] !== hostname)
    return { ...scope, unavailable: 'multiple-hosts' };

  const views = measurementViews;
  const dailyQuery = db
    .select({
      date: views.day,
      views:
        sql<number>`sum(case when ${views.page} <> ${NOT_FOUND_PAGE} then ${views.views} else 0 end)`.mapWith(
          Number
        ),
    })
    .from(views)
    .where(
      and(
        eq(views.siteId, siteId),
        eq(views.revision, config.revision),
        gte(views.day, from),
        lte(views.day, to)
      )
    )
    .groupBy(views.day)
    .orderBy(views.day);
  let daily: Awaited<typeof dailyQuery>;
  let audience: Extract<TraksComparison, { views: number }>['audience'];

  if (config.mode === 'private' || from < measurementFirstDay(MEASUREMENT_COOKIE_DAYS, now)) {
    daily = await dailyQuery;
    audience = { unavailable: config.mode === 'private' ? 'private' : 'retention' };
  } else {
    const browsers = measurementBrowsers;
    const sessions = measurementSessions;
    const [days, [browserCount], [sessionCount]] = await db.batch([
      dailyQuery,
      db
        .select({ count: sql<number>`count(distinct ${browsers.browser})`.mapWith(Number) })
        .from(browsers)
        .where(
          and(
            eq(browsers.siteId, siteId),
            eq(browsers.revision, config.revision),
            gte(browsers.day, from),
            lte(browsers.day, to)
          )
        ),
      db
        .select({ count: count() })
        .from(sessions)
        .where(
          and(
            eq(sessions.siteId, siteId),
            eq(sessions.revision, config.revision),
            gte(sessions.day, from),
            lte(sessions.day, to)
          )
        ),
    ]);
    daily = days;
    audience = browserCount.count
      ? { sessions: sessionCount.count || null, browsers: browserCount.count }
      : { unavailable: 'no-consent-data' };
  }
  if (!daily.length) return { ...scope, unavailable: 'no-traffic' };
  return { ...scope, daily, views: daily.reduce((total, day) => total + day.views, 0), audience };
}
