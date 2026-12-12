# R2 access: allow downloads only from sltp-app.com

Goal: a data file in the R2 bucket downloads only when the request comes from
`https://sltp-app.com`. Everything else is refused.

Short answer: Cloudflare can do this on the bucket's custom domain with a WAF
custom rule that reads the `Referer` header. It stops hotlinks and simple
scrapers. It does not stop a person who sets the header by hand: `curl -H
"Referer: https://sltp-app.com/"` passes any such rule. Treat it as a gate for
casual use, not as a secret.

## What is true now

Checked in the Cloudflare account on 12 December 2026:

- Bucket `sltp-market-data` exists and serves on the custom domain
  `data.sltp-app.com`. The certificate and the ownership check are active.
- The `r2.dev` public address is **off**, so the custom domain is the only
  public door.
- Bucket CORS allows `https://sltp-app.com`, `https://www.sltp-app.com` and the
  Vite dev origins, with `GET` and `HEAD`. A read from the site returns the
  right `access-control-allow-origin`, and a `Range` read returns `206`.
- A data file ships with `cache-control: public, max-age=604800`, so the edge
  keeps a copy.

Still open, and this is the work below:

- `GET https://data.sltp-app.com/META/version.txt` returns `200` with no
  `Referer`.
- The same request with `Referer: https://evil.example/` also returns `200`.
- No WAF custom rule exists on the zone yet.

## Steps (Cloudflare dashboard, sltp-app.com zone)

The bucket must be served on its own domain for this. A WAF rule does not see
traffic on the `r2.dev` address.

Steps 1 to 3 are done and checked. Step 4 is the part that is left.

1. **Custom domain.** Done: `data.sltp-app.com` is connected and active.
2. **Turn off `r2.dev`.** Done: the managed address is disabled.
3. **CORS.** Done: the site origins are the only ones with a read method.
4. **WAF rules.** Security > WAF > Custom rules > Create rule. Add two rules.
   The token in `.env` has no WAF permission, so this is either a dashboard
   click or one more permission on the token (Zone > WAF > Edit).
   Scope both to the data host.

   Rule 1, block a cross-site browser request:

   - Name: `R2 data: block cross-site`
   - Expression:
     ```
     (http.host eq "data.sltp-app.com" and http.request.headers["sec-fetch-site"][*] eq "cross-site")
     ```
   - Action: Block

   Rule 2, block a referer from another site:

   - Name: `R2 data: block foreign referer`
   - Expression:
     ```
     (http.host eq "data.sltp-app.com" and http.referer ne "" and not http.referer contains "https://sltp-app.com/")
     ```
   - Action: Block

   Both expressions use only features on the free plan: `contains`, `eq`,
   `ne`, and header lookups. The `matches` operator (regular expressions) needs
   a paid plan, so it is not used here.

5. **Check.** From a terminal:

   ```bash
   # No referer: still 200. This keeps the health check and the Python client.
   curl -s -o /dev/null -w "%{http_code}\n" https://data.sltp-app.com/META/version.txt

   # Foreign referer: now 403.
   curl -s -o /dev/null -w "%{http_code}\n" \
     -H "Referer: https://evil.example/" https://data.sltp-app.com/META/version.txt

   # The site's own referer: 200.
   curl -s -o /dev/null -w "%{http_code}\n" \
     -H "Referer: https://sltp-app.com/" https://data.sltp-app.com/META/version.txt
   ```

   Then open Research on the live site and confirm the data download starts.

## What still works, and why

- **Browser downloads from the site.** `frontend/index.html` now pins
  `<meta name="referrer" content="strict-origin-when-cross-origin">`. A fetch
  from `sltp-app.com` to `data.sltp-app.com` then sends `Referer:
  https://sltp-app.com/`, which rule 2 allows. The header carries the origin
  only, never the page path.
- **Workers.** `store/opfsWrite.worker.ts` and `store/engine.worker.ts` use the
  page's referrer policy, so their requests carry the same referer.
- **The API health check.** `backend/app/health.py` reads
  `{DATA_URL}/META/manifest.json` with no `Referer`. Rule 2 skips an empty
  referer on purpose, so the check keeps working.
- **The Python client.** The `sltp` package fills `~/.sltp/cache` from the same
  host with no `Referer`. It also keeps working.

## What now fails

- Any other site that embeds a file or fetches it from a browser. This is the
  hotlink case, and it is the point.
- `curl` with a referer from another site. `curl` with no referer still passes.

## The CLI, later

Empty referers are allowed for now. A `curl` call, the Render health check and
the Python client all keep working.

The stronger path, when the CLI needs its own door:

1. The CLI stores a key in `~/.sltp/credentials`: `sltp add <username>
   <api_key>`.
2. The key is the one the site already mints under Settings > API keys. The
   backend keeps only its SHA-256 hash (`backend/app/users/api_keys.py`), so
   the check is a hash lookup, not a plain compare.
3. The CLI sends the key to the API and gets back a short-lived signed data
   link, or the key itself as a header on every data request.
4. The WAF rule then accepts a request with a valid token and nothing else.
   Signed tokens need the WAF function `is_timed_hmac_valid_v0()`, which is a
   Pro plan feature, or a Worker in front of the bucket.

Until that exists, keep the empty referer allowed. Blocking it now breaks the
CLI and the health check for no gain.

## If a real gate is needed

The stronger options both cost more than a header rule:

- **Signed links, checked at the edge.** Cloudflare's WAF function
  `is_timed_hmac_valid_v0()` validates a token in the URL. It needs a Pro plan
  or above. Links must then be minted per download, which means a Worker or an
  API call, and the CLI and the health check need tokens too.
- **Presigned S3 URLs.** These work only on the
  `<account>.r2.cloudflarestorage.com` host, not on a custom domain. They also
  expire in at most 7 days and are bearer tokens, so a copied link works until
  it expires.

Pick one of these only if scraping becomes a real cost. Until then, the two
WAF rules above cover the request.
