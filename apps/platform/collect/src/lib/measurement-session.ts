import {
  ACTIVE_SAMPLE_SECONDS,
  SESSION_IDLE_SECONDS,
  type MeasurementConversion,
  type MeasurementSource,
} from '@traks/shared';
import { parseUA } from './ua';

export interface SessionScope {
  siteId: string;
  revision: number;
  key: string;
  browser: string;
}

export const activeMeasurement = `
  EXISTS (SELECT 1 FROM sites JOIN api_keys ON api_keys.site_id = sites.id
    WHERE sites.id = ? AND sites.measurement_revision = ?
      AND api_keys.key = ? AND api_keys.revoked_at IS NULL)
`;

const latestActiveStart = `
  SELECT started_at FROM (
    SELECT started_at, last_activity FROM measurement_sessions
    WHERE site_id = ? AND revision = ? AND browser = ?
    ORDER BY started_at DESC LIMIT 1
  ) WHERE last_activity > unixepoch() - ${SESSION_IDLE_SECONDS}
`;

export function sessionPageView(
  db: D1Database,
  scope: SessionScope,
  day: string,
  entrance: string,
  source: MeasurementSource,
  userAgent: string
): D1PreparedStatement {
  const { siteId, revision, browser, key } = scope;
  const ua = parseUA(userAgent);
  const device = /ipad|tablet/i.test(userAgent)
    ? 'tablet'
    : ua.browser !== 'Other' || /android|iphone|mobile/i.test(userAgent)
      ? ua.deviceType
      : 'unknown';
  return db
    .prepare(
      `
      INSERT INTO measurement_sessions
        (site_id, revision, browser, started_at, day, last_activity, entrance, source,
          device, family, pageviews, is_returning)
      SELECT ?, ?, ?, coalesce((${latestActiveStart}), unixepoch()), ?, unixepoch(), ?, ?, ?, ?, 1,
        EXISTS (SELECT 1 FROM measurement_sessions WHERE site_id = ? AND revision = ? AND browser = ?)
      WHERE ${activeMeasurement}
      ON CONFLICT (site_id, revision, browser, started_at) DO UPDATE SET
        last_activity = max(last_activity, excluded.last_activity), pageviews = pageviews + 1
    `
    )
    .bind(
      siteId,
      revision,
      browser,
      siteId,
      revision,
      browser,
      day,
      entrance,
      source,
      device,
      ua.browser,
      siteId,
      revision,
      browser,
      siteId,
      revision,
      key
    );
}

export function sessionActivity(db: D1Database, scope: SessionScope): D1PreparedStatement {
  const { siteId, revision, browser, key } = scope;
  return db
    .prepare(
      `
      UPDATE measurement_sessions
      SET last_sample = unixepoch(), last_activity = unixepoch(),
        active_seconds = active_seconds + ${ACTIVE_SAMPLE_SECONDS}
      WHERE site_id = ? AND revision = ? AND browser = ? AND started_at = (${latestActiveStart})
        AND started_at <= unixepoch() - ${ACTIVE_SAMPLE_SECONDS}
        AND last_sample <= unixepoch() - ${ACTIVE_SAMPLE_SECONDS} AND ${activeMeasurement}
    `
    )
    .bind(siteId, revision, browser, siteId, revision, browser, siteId, revision, key);
}

export function sessionConversion(
  db: D1Database,
  scope: SessionScope,
  event: MeasurementConversion
): [D1PreparedStatement, D1PreparedStatement] {
  const { siteId, revision, browser, key } = scope;
  const session = `
    site_id = ? AND revision = ? AND browser = ? AND started_at = (${latestActiveStart})
      AND ${activeMeasurement}
  `;
  const bindings = [siteId, revision, browser, siteId, revision, browser, siteId, revision, key];
  return [
    db
      .prepare(
        `
        INSERT INTO measurement_conversions (site_id, revision, day, event, count)
        SELECT site_id, revision, day, ?, 1 FROM measurement_sessions WHERE ${session}
        ON CONFLICT (site_id, revision, day, event) DO UPDATE SET count = count + 1
      `
      )
      .bind(event, ...bindings),
    db
      .prepare(
        `UPDATE measurement_sessions SET converted = 1, last_activity = unixepoch() WHERE ${session}`
      )
      .bind(...bindings),
  ];
}
