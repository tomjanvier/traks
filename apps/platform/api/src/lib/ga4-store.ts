import { and, eq, isNull, lte } from 'drizzle-orm';
import { ga4Connections } from '../db/schema';
import type { Variables } from '../types';
import {
  Ga4Error,
  ga4TokenRequest,
  openGa4Tokens,
  sealGa4Tokens,
  type Ga4Config,
} from './ga4-oauth';

export type Ga4Connection = typeof ga4Connections.$inferSelect;
type DB = NonNullable<Variables['db']>;

export function ga4Grant(row: Ga4Connection) {
  return and(
    eq(ga4Connections.siteId, row.siteId),
    eq(ga4Connections.userId, row.userId),
    eq(ga4Connections.workspaceId, row.workspaceId),
    eq(ga4Connections.grantId, row.grantId)
  );
}

export async function ga4Connection(db: DB, siteId: string): Promise<Ga4Connection | undefined> {
  const [row] = await db.select().from(ga4Connections).where(eq(ga4Connections.siteId, siteId));
  return row;
}

const reconnectError = () =>
  new Ga4Error(409, 'Reconnect Google Analytics to restore access.', undefined, true);
const concurrentError = () =>
  new Ga4Error(503, 'The Google connection is updating. Try again shortly.', 2);

async function ga4Access(
  db: DB,
  config: Ga4Config,
  row: Ga4Connection,
  rejected?: string
): Promise<{ access: string; ciphertext: string }> {
  if (!row.ciphertext) throw reconnectError();
  const sameSecret = and(ga4Grant(row), eq(ga4Connections.ciphertext, row.ciphertext));
  let tokens: Awaited<ReturnType<typeof openGa4Tokens>>;
  try {
    tokens = await openGa4Tokens(config, row, row.ciphertext);
  } catch (error) {
    await db.update(ga4Connections).set({ ciphertext: null }).where(sameSecret);
    throw error;
  }
  if (tokens.expiresAt > Date.now() + 60_000 && rejected !== tokens.access) {
    return { access: tokens.access, ciphertext: row.ciphertext };
  }

  const now = Date.now();
  const until = now + 15_000;
  const [leased] = await db
    .update(ga4Connections)
    .set({ refreshLeaseUntil: until })
    .where(and(sameSecret, lte(ga4Connections.refreshLeaseUntil, now)))
    .returning({ id: ga4Connections.grantId });
  if (!leased) throw concurrentError();
  const lease = and(sameSecret, eq(ga4Connections.refreshLeaseUntil, until));
  try {
    const refreshed = await ga4TokenRequest(config, { refresh: tokens.refresh });
    const ciphertext = await sealGa4Tokens(config, row, refreshed);
    const [saved] = await db
      .update(ga4Connections)
      .set({ ciphertext, refreshLeaseUntil: 0 })
      .where(lease)
      .returning({ id: ga4Connections.grantId });
    if (!saved) throw concurrentError();
    return { access: refreshed.access, ciphertext };
  } catch (error) {
    const revoked = error instanceof Ga4Error && error.reconnect;
    await db
      .update(ga4Connections)
      .set(revoked ? { ciphertext: null, refreshLeaseUntil: 0 } : { refreshLeaseUntil: 0 })
      .where(lease);
    throw error;
  }
}

export async function withGa4Access<T>(
  db: DB,
  config: Ga4Config,
  row: Ga4Connection,
  run: (token: string) => Promise<T>
): Promise<T> {
  const { access } = await ga4Access(db, config, row);
  try {
    return await run(access);
  } catch (error) {
    if (!(error instanceof Ga4Error && error.reconnect)) throw error;
  }
  const latest = await ga4Connection(db, row.siteId);
  if (!latest || latest.grantId !== row.grantId) throw concurrentError();
  const refreshed = await ga4Access(db, config, latest, access);
  // One retry on authentication failure. Permission and quota errors never refresh the token.
  try {
    return await run(refreshed.access);
  } catch (error) {
    if (error instanceof Ga4Error && error.reconnect) {
      await db
        .update(ga4Connections)
        .set({ ciphertext: null })
        .where(and(ga4Grant(row), eq(ga4Connections.ciphertext, refreshed.ciphertext)));
    }
    throw error;
  }
}

export async function setGa4Property(
  db: DB,
  row: Ga4Connection,
  propertyId: string,
  propertyName: string
) {
  const [updated] = await db
    .update(ga4Connections)
    .set({
      propertyId,
      propertyName,
      selectionId: crypto.randomUUID(),
      linkedAt: Date.now(),
    })
    .where(
      and(
        ga4Grant(row),
        row.selectionId
          ? eq(ga4Connections.selectionId, row.selectionId)
          : isNull(ga4Connections.selectionId)
      )
    )
    .returning({ id: ga4Connections.grantId });
  if (!updated) throw concurrentError();
}
