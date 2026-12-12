# R2 access: allow downloads only from sltp-app.com

Goal: a data file in the R2 bucket downloads only when the request comes from
`https://sltp-app.com`. Everything else is refused.

Short answer: Cloudflare can do this on the bucket's custom domain with a WAF
custom rule that reads the `Referer` header. It stops hotlinks and simple
scrapers. It does not stop a person who sets the header by hand: `curl -H
"Referer: https://sltp-app.com/"` passes any such rule. Treat it as a gate for
casual use, not as a secret.

## What is true now

Checked on 12 December 2026:

- `GET https://data.sltp-app.com/META/version.txt` returns `200` with no
  `Referer`.
- The same request with `Referer: https://evil.example/` also returns `200`.

So the bucket is open to every caller today.

## Steps (Cloudflare dashboard, sltp-app.com zone)

The bucket must be served on its own domain for this. A WAF rule does not see
traffic on the `r2.dev` address.

1. **Custom domain.** R2 > the bucket > Settings > Public access > Custom
   domains > Connect `data.sltp-app.com`. It is already in use, so this step
   is likely done.
2. **Turn off `r2.dev`.** Same page: disable the `r2.dev` public address. If it
   stays on, anyone can skip the custom domain and the rule below.
3. **CORS.** R2 > the bucket > Settings > CORS policy. Keep only the site:

   ```json
   [
     {
       "AllowedOrigins": ["https://sltp-app.com"],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["*"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   `www.sltp-app.com` redirects to the bare domain, so it needs no entry.
4. **WAF rules.** Security > WAF > Custom rules > Create rule. Add two rules.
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
