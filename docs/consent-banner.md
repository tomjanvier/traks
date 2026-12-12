# Analytics consent banner

For a site using cookie measurement, select **Use the built-in consent banner**
when copying the snippet in the site's installation settings. It appears before
the first choice. After a choice, the Privacy button lets the visitor review it
or withdraw consent. The banner supports French and English.

Use the default snippet if your site already has a consent manager. It continues
to listen for `traks:consent` after signaling `traks:ready`. Install one version
of the tracker on a page. When switching to private measurement, replace the
cookie snippet on all pages and 404 templates with the generated private snippet.
Private measurement does not load the banner or use browser storage.

## Existing TomStats inline integrations

If your site explicitly asks for permission before posting to the **legacy**
`/api/event` collector and uses the `tomstats-consent-v1` preference, replace
the old inline script with the compatibility snippet. Deploy the collector
before updating the site's markup. This does not switch the site's measurement
mode or change its analytics history.

Example with fictional values:

```html
<script
  defer
  crossorigin="anonymous"
  referrerpolicy="no-referrer"
  src="https://collect.example.com/consent-legacy-v1.js"
  data-traks-legacy='{"siteKey":"pb_live_example","hosts":["www.example.com"],"pages":{"/":"/","/about":"/about"}}'
></script>
```

- Keep the existing public site key, allowed hosts, fixed page labels and
  normalization rules. Use the same collector origin in the script URL and in
  the page's `script-src` and `connect-src` rules, if present. When generating
  the HTML, escape the JSON as an attribute.
- Preserve the existing optional `sections` and `spa` settings. Put `data-404`
  only on true public 404 responses. If an app determines 404s through its
  router, preserve that route signal when integrating the tracker. Use the
  supported `appNotFound` check only if that app renders the matching placeholder.
- Verify that the old tag is gone, including from the upstream build and any
  Cloudflare HTML transformation. With a fresh browser, accept, decline,
  withdraw, reload and navigate to another public page and a 404. Check the
  collector receives requests once per view after acceptance and none after
  decline or withdrawal. In private mode, confirm that only storage-free
  page and 404 counts are sent.
