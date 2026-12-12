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

The WAF rules are now on the zone and tested. See "Rules that are live" below.

## Steps (Cloudflare dashboard, sltp-app.com zone)

The bucket must be served on its own domain for this. A WAF rule does not see
traffic on the `r2.dev` address.

Steps 1 to 4 are all done. The rules sit in the zone's custom rules phase, so
`Security > WAF > Custom rules` in the dashboard shows them.

1. **Custom domain.** Done: `data.sltp-app.com` is connected and active.
2. **Turn off `r2.dev`.** Done: the managed address is disabled.
3. **CORS.** Done: the site origins are the only ones with a read method.
4. **WAF rules.** Done. The API token now carries Zone WAF Read and Edit.

## Rules that are live

Rule 1, block a cross-site browser request:

```
(http.host eq "data.sltp-app.com"
 and any(http.request.headers["sec-fetch-site"][*] eq "cross-site")
 and not http.referer contains "localhost"
 and not http.referer contains "127.0.0.1")
```

Rule 2, block a referer from another site:

```
(http.host eq "data.sltp-app.com"
 and http.referer ne ""
 and not http.referer contains "https://sltp-app.com/"
 and not http.referer contains "localhost"
 and not http.referer contains "127.0.0.1")
```

Both actions are Block. Two details cost a round of testing:

- The header lookup returns a list, so it needs `any(...)` around it. Without
  `any`, the API rejects the rule with "expected value of type Bool, but got
  Array<Bool>".
- The localhost exception keeps the dev server (`http://localhost:5173`) able
  to download bars. A browser on localhost is cross-site to the data host, so
  rule 1 would otherwise block every dev download.

Both expressions use only free plan features: `contains`, `eq`, `ne`, `any`
and header lookups. The `matches` operator (regular expressions) needs a paid
plan, so it is not used.

The old `GET /zones/{id}/filters` endpoint still answers 403. It is the retired
firewall API; the ruleset entrypoint is the one that matters.

## Signed links are live (the real gate)

Checked 12 December 2026. The WAF rules above are now the second layer:
readers no longer touch the public bucket at all.

- **Backend.** `GET /api/data/link?key=...` (`backend/app/data_link.py`)
  checks the login — a Supabase session token or an `sltp_` API key — then
  signs one archive key for 60 seconds. Only `MARKET_DATA/*.bin|*.parquet`
  plus `META/manifest.json` and `META/version.txt` can be signed. Replies are
  ~350 bytes. Needs `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`
  and `CLOUDFLARE_URL` on the host (all four are set on Render).
- **Web.** `frontend/lib/dataLink.ts` mints one link per key and reuses it
  until it is close to expiring. Manifest, bundles, and `Range` reads all go
  through it (`sync.ts`, `remoteBars.ts`). The engine worker's fetch bridge
  mints its own links with sync requests (`engine.worker.ts`); the login
  rides along with every kernel message that may download. Signed out, the
  reader is told to sign in. Verified in the browser: link `200`, manifest
  `200`, bundle `Range` `206`.
- **CLI.** `sltp data login --token <key>` stores the key; data commands use
  signed links and fall back to the public bucket only when the route is
  missing. Verified working.

The WAF rules stay: they still block hotlinks from other sites for anything
that reads the custom domain directly (health check, CLI fallback).

From a terminal:

```bash
# No referer: 200. This keeps the health check and the Python client.
curl -s -o /dev/null -w "%{http_code}\n" https://data.sltp-app.com/META/version.txt

# Foreign referer: 403.
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "Referer: https://evil.example/" https://data.sltp-app.com/META/version.txt

# The site's own referer: 200.
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "Referer: https://sltp-app.com/" https://data.sltp-app.com/META/version.txt
```

Result on 12 December 2026, with `META/version.txt`:

| Request | Code |
| --- | --- |
| no referer | 200 |
| `Referer: https://sltp-app.com/` | 200 |
| same, plus `Sec-Fetch-Site: same-site` | 200 |
| `Referer: http://localhost:5173/`, cross-site | 200 |
| `Referer: http://127.0.0.1:5173/`, cross-site | 200 |
| `Referer: https://evil.example/`, cross-site | 403 |
| `Referer: https://evil.example/` | 403 |
| `Referer: https://sltp-app.com.evil.example/` | 403 |

In the browser, against the same host:

- `https://sltp-app.com` fetch: `200`.
- `http://localhost:5173` fetch: `200`, and a `Range` read on a 44 MB bundle
  returns `206`.
- `https://example.com` fetch: refused.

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
