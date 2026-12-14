import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  index,
  primaryKey,
  foreignKey,
} from 'drizzle-orm/sqlite-core';
import { createId } from '@paralleldrive/cuid2';
import type {
  FunnelStep,
  MeasurementConversion,
  MeasurementMode,
  MeasurementRules,
  MeasurementSource,
  SegmentFilters,
} from '@traks/shared';

// ============ Users (owned by Better Auth; app fields alongside) ============
export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    emailVerified: integer('email_verified', { mode: 'boolean' }).default(false).notNull(),
    name: text('name'),
    imageUrl: text('image_url'),
    plan: text('plan').$type<'free' | 'pro' | 'business'>().default('free').notNull(),
    siteLimit: integer('site_limit').default(5).notNull(),
    /** True only for the user who claimed the instance. Members lose their
     *  account when they lose their last workspace; the owner never does. */
    isInstanceOwner: integer('is_instance_owner', { mode: 'boolean' }).default(false).notNull(),
    // Dodo Payments linkage
    dodoCustomerId: text('dodo_customer_id'),
    dodoSubscriptionId: text('dodo_subscription_id'),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  },
  table => [uniqueIndex('users_email_idx').on(table.email)]
);

// ============ Auth (Better Auth core tables) ============
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    /** Better Auth organization plugin session field. */
    activeOrganizationId: text('active_organization_id'),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
  },
  table => [
    uniqueIndex('sessions_token_idx').on(table.token),
    index('sessions_user_id_idx').on(table.userId),
  ]
);

export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp' }),
    refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp' }),
    scope: text('scope'),
    password: text('password'),
    createdAt: integer('created_at', { mode: 'timestamp' }).notNull(),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).notNull(),
  },
  table => [index('accounts_user_id_idx').on(table.userId)]
);

export const verifications = sqliteTable('verifications', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
  createdAt: integer('created_at', { mode: 'timestamp' }),
  updatedAt: integer('updated_at', { mode: 'timestamp' }),
});

// ============ Workspaces (a workspace groups sites; members join per-workspace) ============
// Storage for Better Auth's organization plugin (model "organization" is
// mapped onto this table in lib/auth.ts) - slug/logo/metadata are its fields.
export const workspaces = sqliteTable(
  'workspaces',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    name: text('name').notNull(),
    slug: text('slug').notNull().default(''),
    logo: text('logo'),
    metadata: text('metadata'),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  },
  table => [uniqueIndex('workspaces_slug_idx').on(table.slug)]
);

export const workspaceMembers = sqliteTable(
  'workspace_members',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<'owner' | 'member'>().notNull().default('member'),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  },
  table => [
    uniqueIndex('workspace_members_ws_user_idx').on(table.workspaceId, table.userId),
    index('workspace_members_user_id_idx').on(table.userId),
  ]
);

// ============ Workspace invitations (org plugin model "invitation") ============
// Link-based delivery (instances cannot send email): the row id doubles as
// the invite-URL token, generated by Better Auth. Always email-pinned.
export const workspaceInvitations = sqliteTable(
  'workspace_invitations',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: text('role').notNull().default('member'),
    status: text('status')
      .$type<'pending' | 'accepted' | 'canceled' | 'rejected'>()
      .notNull()
      .default('pending'),
    invitedBy: text('invited_by')
      .notNull()
      .references(() => users.id),
    expiresAt: integer('expires_at', { mode: 'timestamp' }).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  },
  table => [index('workspace_invitations_workspace_id_idx').on(table.workspaceId)]
);

// ============ Sites ============
export const sites = sqliteTable(
  'sites',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    /** Nullable during rollout (expand-contract); app code backfills into the
     *  creator's default workspace and treats membership as the access rule. */
    workspaceId: text('workspace_id').references(() => workspaces.id),
    name: text('name').notNull(),
    domain: text('domain').notNull(),
    /** Site favicon as a data URL, fetched server-side on create/domain
     *  change (never from the browser - no third-party favicon services). */
    favicon: text('favicon'),
    measurementRevision: integer('measurement_revision').notNull().default(0),
    legacyMeasurementUntil: integer('legacy_measurement_until', { mode: 'timestamp_ms' }),
    timezone: text('timezone').default('UTC').notNull(),
    /** Public dashboard at /share/<id>. Traffic panels are always shown when
     *  public; goals, funnels and custom events each need their own opt-in
     *  (their names can reveal business details). */
    public: integer('public', { mode: 'boolean' }).default(false).notNull(),
    publicGoals: integer('public_goals', { mode: 'boolean' }).default(false).notNull(),
    publicFunnels: integer('public_funnels', { mode: 'boolean' }).default(false).notNull(),
    publicEvents: integer('public_events', { mode: 'boolean' }).default(false).notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
    updatedAt: integer('updated_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  },
  table => [
    index('sites_user_id_idx').on(table.userId),
    index('sites_workspace_id_idx').on(table.workspaceId),
    uniqueIndex('sites_domain_idx').on(table.domain),
  ]
);

// A zero revision on sites denotes the existing collector. Explicit changes
// append immutable configurations so reported figures stay tied to their rules.
export const measurementRevisions = sqliteTable(
  'measurement_revisions',
  {
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull(),
    mode: text('mode').$type<MeasurementMode>().notNull(),
    rules: text('rules', { mode: 'json' }).$type<MeasurementRules>().notNull(),
    changedAt: integer('changed_at', { mode: 'timestamp_ms' }).notNull(),
  },
  table => [primaryKey({ columns: [table.siteId, table.revision] })]
);

export const measurementViews = sqliteTable(
  'measurement_views',
  {
    siteId: text('site_id').notNull(),
    revision: integer('revision').notNull(),
    day: text('day').notNull(),
    page: text('page').notNull(),
    views: integer('views').notNull(),
  },
  table => [
    primaryKey({ columns: [table.siteId, table.revision, table.day, table.page] }),
    foreignKey({
      columns: [table.siteId, table.revision],
      foreignColumns: [measurementRevisions.siteId, measurementRevisions.revision],
    }).onDelete('cascade'),
  ]
);

export const measurementBrowsers = sqliteTable(
  'measurement_browsers',
  {
    siteId: text('site_id').notNull(),
    revision: integer('revision').notNull(),
    day: text('day').notNull(),
    browser: text('browser').notNull(),
  },
  table => [
    primaryKey({ columns: [table.siteId, table.revision, table.day, table.browser] }),
    index('measurement_browsers_day_idx').on(table.day),
    foreignKey({
      columns: [table.siteId, table.revision],
      foreignColumns: [measurementRevisions.siteId, measurementRevisions.revision],
    }).onDelete('cascade'),
  ]
);

// Short-lived consented session summaries. Entries retain their first public page and
// coarse acquisition categories, never navigation history or an event payload.
export const measurementSessions = sqliteTable(
  'measurement_sessions',
  {
    siteId: text('site_id').notNull(),
    revision: integer('revision').notNull(),
    browser: text('browser').notNull(),
    startedAt: integer('started_at').notNull(),
    day: text('day').notNull(),
    lastActivity: integer('last_activity').notNull(),
    lastSample: integer('last_sample').notNull().default(0),
    entrance: text('entrance').notNull(),
    source: text('source').$type<MeasurementSource>().notNull(),
    device: text('device').notNull(),
    family: text('family').notNull(),
    pageviews: integer('pageviews').notNull(),
    returning: integer('is_returning').notNull(),
    activeSeconds: integer('active_seconds').notNull().default(0),
    converted: integer('converted').notNull().default(0),
  },
  table => [
    primaryKey({ columns: [table.siteId, table.revision, table.browser, table.startedAt] }),
    index('measurement_sessions_by_site_day_idx').on(table.siteId, table.revision, table.day),
    index('measurement_sessions_by_day_idx').on(table.day),
    foreignKey({
      columns: [table.siteId, table.revision],
      foreignColumns: [measurementRevisions.siteId, measurementRevisions.revision],
    }).onDelete('cascade'),
  ]
);

// Conversion totals are attributed to the UTC day the session started.
export const measurementConversions = sqliteTable(
  'measurement_conversions',
  {
    siteId: text('site_id').notNull(),
    revision: integer('revision').notNull(),
    day: text('day').notNull(),
    event: text('event').$type<MeasurementConversion>().notNull(),
    count: integer('count').notNull(),
  },
  table => [
    primaryKey({ columns: [table.siteId, table.revision, table.day, table.event] }),
    index('measurement_conversions_by_day_idx').on(table.day),
    foreignKey({
      columns: [table.siteId, table.revision],
      foreignColumns: [measurementRevisions.siteId, measurementRevisions.revision],
    }).onDelete('cascade'),
  ]
);

// ============ API Keys ============
// Credentials and authorization attempts are isolated from native analytics.
export const ga4Connections = sqliteTable('ga4_connections', {
  siteId: text('site_id')
    .primaryKey()
    .references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').notNull(),
  grantId: text('grant_id').notNull(),
  ciphertext: text('ciphertext'),
  refreshLeaseUntil: integer('refresh_lease_until').default(0).notNull(),
  propertyId: text('property_id'),
  propertyName: text('property_name'),
  selectionId: text('selection_id'),
  linkedAt: integer('linked_at'),
});

export const ga4Attempts = sqliteTable('ga4_attempts', {
  siteId: text('site_id')
    .primaryKey()
    .references(() => sites.id, { onDelete: 'cascade' }),
  userId: text('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  workspaceId: text('workspace_id').notNull(),
  stateHash: text('state_hash').notNull().unique(),
  verifierHash: text('verifier_hash').notNull(),
  expiresAt: integer('expires_at').notNull(),
  claimed: integer('claimed').default(0).notNull(),
});

// ============ GA4 server-side forwarding ============
// Measurement Protocol credentials for replaying consented events to Google
// Analytics from the collector. The API secret is write-only: no route ever
// returns it, only the measurement id and the enabled state.
export const ga4Forwarding = sqliteTable('ga4_forwarding', {
  siteId: text('site_id')
    .primaryKey()
    .references(() => sites.id, { onDelete: 'cascade' }),
  measurementId: text('measurement_id').notNull(),
  apiSecret: text('api_secret').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).default(false).notNull(),
  updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
});

export const apiKeys = sqliteTable(
  'api_keys',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id),
    name: text('name').notNull().default('Default'),
    key: text('key').notNull(), // "pb_live_xxxx"
    lastUsedAt: integer('last_used_at', { mode: 'timestamp' }),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
    revokedAt: integer('revoked_at', { mode: 'timestamp' }),
  },
  table => [
    uniqueIndex('api_keys_key_idx').on(table.key),
    index('api_keys_site_id_idx').on(table.siteId),
    index('api_keys_user_id_idx').on(table.userId),
  ]
);

// ============ Personal API tokens (MCP / management API) ============
export const apiTokens = sqliteTable(
  'api_tokens',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** The single workspace this token can reach. Tokens never span the
     *  owner's other workspaces - mint one per workspace instead. */
    workspaceId: text('workspace_id').references(() => workspaces.id, { onDelete: 'cascade' }),
    /** SHA-256 hex of the secret - the secret itself is shown exactly once. */
    tokenHash: text('token_hash').notNull(),
    /** Last 4 characters of the secret, for display in the token list. */
    suffix: text('suffix').notNull(),
    /** 'read' = stats only (GET); 'manage' = also create/update/delete config. */
    scope: text('scope').$type<'read' | 'manage'>().default('manage').notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
    lastUsedAt: integer('last_used_at', { mode: 'timestamp' }),
  },
  table => [
    uniqueIndex('api_tokens_hash_idx').on(table.tokenHash),
    index('api_tokens_user_id_idx').on(table.userId),
  ]
);

// ============ Goals (conversion targets: a custom event name or a pathname) ============
export const goals = sqliteTable(
  'goals',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    type: text('type').$type<'event' | 'page'>().notNull(),
    /** event_name for 'event' goals, pathname for 'page' goals (a trailing
     *  '/*' makes it a section prefix). */
    target: text('target').notNull(),
    /** Optional event-prop exact-match condition (both set or both null). */
    propKey: text('prop_key'),
    propValue: text('prop_value'),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  },
  table => [index('goals_site_id_idx').on(table.siteId)]
);

// ============ Segments (named saved filter sets) ============
export const segments = sqliteTable(
  'segments',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Filter dimensions to apply together, validated by createSegmentSchema. */
    filters: text('filters', { mode: 'json' }).$type<SegmentFilters>().notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  },
  table => [index('segments_site_id_idx').on(table.siteId)]
);

// ============ Funnels (ordered conversion steps over pages/events) ============
export const funnels = sqliteTable(
  'funnels',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    siteId: text('site_id')
      .notNull()
      .references(() => sites.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** Ordered steps (2-8), validated by createFunnelSchema at the API edge. */
    steps: text('steps', { mode: 'json' }).$type<FunnelStep[]>().notNull(),
    createdAt: integer('created_at', { mode: 'timestamp' }).$defaultFn(() => new Date()),
  },
  table => [index('funnels_site_id_idx').on(table.siteId)]
);
