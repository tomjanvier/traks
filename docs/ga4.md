# Google Analytics 4 connection

The Google Analytics 4 tab retrieves read-only reports for one site. Traks tracking, consent, imports, and data retention work independently. Workspace owners can remove a link. Only the owner who granted Google access can discover properties or view the linked reports.

## Isolated pilot

1. Use a staging Traks instance with its own API Worker, D1 database and HTTPS origin. Apply migrations through `0032_ga4_connections.sql` before enabling the integration. For local D1, use `yarn workspace @traks/platform-api db:migrate:dev` with the repository's local development configuration.
2. In Google Cloud, enable the Google Analytics Admin API and Google Analytics Data API. Configure an OAuth consent screen and a **Web application** client. Register the exact dashboard origin followed by `/api/ga4/callback` as its authorized redirect URI. Add the pilot account as a test user if needed and give it viewer access to a test GA4 property. Use a dedicated Google Cloud project so a Google-side revocation has a predictable scope. External apps in Testing issue seven-day refresh tokens for Analytics access. [Google web server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Google token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)
3. Configure the **API Worker**. The brand Worker must preserve the dashboard origin and forward the callback and its cookie unchanged. Review Cloudflare Workers Logs, traces, Logpush and any reverse proxy before starting OAuth. Exclude callback query strings from logging on every hop. Google places the short-lived authorization code and state in the callback URL. The application adds no GA4 credential logs, responds with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`, and redirects successful and declined requests to a clean site URL. [Cloudflare invocation logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/#invocation-logs)
4. Set `GA4_ENABLED=true` on staging after these checks. From the site dashboard, open **Google Analytics 4**, authorize read-only access, choose a property, and link it. Compare the same dates **and exact hostname** with GA4. Check the four report shapes against a real property, including the hostname filter, using the Data API compatibility tool if Google rejects a combination. Compare reports for two hosts in a shared property, reconnect after revocation, then measure response times and quota use. [GA4 compatibility](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/checkCompatibility) · [GA4 quotas](https://developers.google.com/analytics/devguides/reporting/data/v1/quotas)

| Binding | Purpose |
| --- | --- |
| `GA4_ENABLED` | Optional flag, off unless set to `true`. |
| `GA4_COMPARE_ENABLED` | Optional comparison flag, off unless set to `true`. Requires the Google integration. |
| `GA4_REDIRECT_URI` | Exact callback URL. Local development may use `http://localhost` with the dashboard port. |
| `GA4_CLIENT_ID` | Google OAuth web client ID. |
| `GA4_CLIENT_SECRET` | Google OAuth client secret. |
| `GA4_TOKEN_KEY` | Independent, 32 random bytes, base64url without padding. |

Use the API Worker's Cloudflare secrets for the OAuth client credentials and encryption key. The dev script takes its corresponding inputs from Doppler. Keep the encryption key stable across ordinary deploys and retain it in your authorized secrets backup. Changing it requires users to reconnect. The Worker encrypts the two Google tokens with AES‑256‑GCM before D1 storage, with a fresh nonce and authentication tied to the site, workspace, user and connection. D1 never stores the Google client secret, encryption key, raw OAuth state, PKCE verifier or tokens in clear. [Cloudflare secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)

## Reports and quotas

Reports cover up to 366 inclusive days in the GA4 property timezone. They are restricted to the exact Traks hostname. A property that measures several aliases will report only the matching hostname. The UI shows GA4 definitions, fetch time and any thresholding, sampling or grouped-row signal returned by Google. Google aggregates and attribution follow property settings, so cross-host sessions and key events can differ from an unfiltered GA4 report. [GA4 metrics and dimensions](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema)

Each uncached date range uses one batch for totals, daily traffic, channels and devices. Only validated site links can read the two-minute report cache. The cache and cooldowns live in a single Worker isolate. Rate limits use the instance's `AUTH_LIMIT` binding when present. One authentication retry can follow a Google 401. Quota and transient errors pause further requests for the link in that isolate. An expired or revoked Google refresh token prompts the owner to reconnect. A remote revocation can take up to the report cache TTL to become visible. Reports never request page URLs, event names, referrers, user dimensions or arbitrary GA queries. [GA4 batch reports](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/properties/batchRunReports)

## Compare with Traks

With `GA4_COMPARE_ENABLED=true`, the owner who linked the property can toggle **Compare with Traks** inside the site's Google Analytics 4 tab. Both queries use the selected inclusive dates. The browser requests one additional Traks read when comparison is open and reuses the GA4 result from that tab. The Traks read uses site and revision IDs. Google receives an exact, case-insensitive hostname filter. Comparison reads the measurement tables and leaves Traks history, imported data and Google reports available in their respective views. No new migration is needed. [Inclusive dates](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/DateRange)

| Metric | Traks | GA4 | Difference |
| --- | --- | --- | --- |
| Page views | Recorded views of allowed public pages. The separate Traks 404 bucket is excluded. | Views attributed to the hostname. Google may cover pages outside the Traks allowlist, including 404s if tagged. | Count and percentage on compatible dates. |
| Sessions | Consented starts, with a 30-minute inactivity window and 30-day reporting retention. | Starts attributed by GA4 under the property and session rules. | Indicative count and percentage on compatible dates. |
| Audience | Distinct consented browsers, deduplicated across the range. | Distinct active users according to the property reporting identity and engagement definition. | Separate figures only. |

The count difference is GA4 minus Traks. The relative difference divides that count by the Traks figure when it is positive. Both figures may be displayed while the difference is unavailable. An actual zero is distinct from a missing row. Privacy thresholds and other Google quality signals suppress differences for the affected totals or daily report. Recent Google counts may still change during processing. [GA4 metrics](https://developers.google.com/analytics/devguides/reporting/data/v1/api-schema) · [Thresholds and sampling](https://developers.google.com/analytics/devguides/reporting/data/v1/reporting-data-expectations) · [Data freshness](https://support.google.com/analytics/answer/11198161)

Traks measurement buckets are UTC. Totals can show side by side for a different GA4 timezone, with the two timezones labeled and no difference. Daily comparison requires both GA4 reports to confirm UTC. Use dates through yesterday UTC, with every full day under one immutable measurement configuration whose only allowed host is the site's exact hostname. Legacy data, multi-host aggregates and transition days remain in native Traks history. The available Traks aggregates cannot recover hostname or hourly detail retrospectively. The comparison explains private mode, missing consented data and age limits.

For the comparison pilot, enable the second flag only on staging after the OAuth checks above. Use a single-host Traks test site and a UTC GA4 test property tagging the same public pages, with equivalent consent and traffic rules. Wait at least 48 hours after generating traffic, then select full days within that configuration. Repeat with a different GA4 timezone, a second host under the same GA4 property, missing consented traffic and a range that crosses a Traks settings change. Try a mismatched property, verify missing rows stay blank, and confirm the native totals before and after the comparison agree. Turn off `GA4_COMPARE_ENABLED` to remove comparison while leaving the separate GA4 view available.

## Disconnect and rollback

**Disconnect Google for this site** removes its mapping and encrypted credential in the same D1 batch as any pending authorization attempt. To revoke consent at Google, use the account's third-party connections. Google revokes project-wide access for that user, so other links authorized by the same account and project may need to reconnect. [Google account connections](https://myaccount.google.com/connections) · [Google revocation](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke)

Set `GA4_ENABLED=false` to hide the tab and disable the integration. Migration `0032` only adds `ga4_attempts` and `ga4_connections` so this rollback can keep both tables through an application downgrade. For a permanent uninstall, disable the flag first and remove those two tables in a separate forward migration. Recreate them in a new migration before any later reinstallation. Native Traks data is independent. Cloudflare D1 backups follow the configured retention policy. [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

## Local verification

Run `node --test scripts/test-ga4.mjs scripts/test-measurement.mjs` with repository dependencies installed. The GA4 suite uses the actual Worker and local D1 with simulated Google API replies. No Google credentials are needed.
