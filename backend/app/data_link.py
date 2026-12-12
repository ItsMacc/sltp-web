# data_link.py — short-lived download links for the market archive.
#
# The bucket's custom domain answers anyone who asks, so readers never
# download straight from it. They ask here first: this route checks the
# caller's login, then signs one R2 key for 60 seconds. A signed link
# carries its own proof, so it needs no referer and it supports Range
# reads — charts keep working with no second path.
#
# Both logins work: a Supabase session token (the browser sends it already)
# or an sltp_ API key (the CLI). get_current_user accepts both, so this
# route does not care which one called.

# -------- Imports --------
import hashlib
import hmac
import os
import time

from datetime import datetime, timezone
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth.jwt_auth import get_current_user

# -------- Configuration --------
router = APIRouter(prefix="/api/data", tags=["data"])

# A link must be usable at request start only; R2 checks the signature when
# the download opens, not while it runs. 60 seconds bounds a leaked link
# without hurrying a slow client.
LINK_TTL_S = 60

# One caller can mint this many links a minute. The cap is per user id, in
# memory: it stops a logged-in caller from minting links for the whole
# internet, and at this size one process holds the whole count.
LINKS_PER_MINUTE = 180

# Only archive bytes may be signed: bundles and sidecars under MARKET_DATA,
# plus the two META files every reader starts from. Anything else gets a 400,
# so a caller cannot turn this route into a proxy for other buckets or keys.
_META_KEYS = frozenset({"META/manifest.json", "META/version.txt"})
_BUNDLE_SUFFIXES = (".bin", ".parquet")

_hits: dict[str, list[float]] = {}


# -------- Helpers --------
def _r2_config() -> tuple[str, str, str, str]:
    """Returns (host, bucket, key_id, secret), or raises naming the gap."""
    key_id = os.environ.get("R2_ACCESS_KEY_ID", "")
    secret = os.environ.get("R2_SECRET_ACCESS_KEY", "")
    missing = [name for name, value in
               (("R2_ACCESS_KEY_ID", key_id), ("R2_SECRET_ACCESS_KEY", secret)) if not value]
    if missing:
        raise RuntimeError(
            f"Missing {', '.join(missing)} — set them on the host "
            "(R2 dashboard: Manage R2 API tokens).")
    endpoint = os.environ.get("CLOUDFLARE_URL", "").rstrip("/") or (
        f"https://{os.environ['CLOUDFLARE_ACCOUNT_ID']}.r2.cloudflarestorage.com"
        if os.environ.get("CLOUDFLARE_ACCOUNT_ID") else "")
    if not endpoint:
        raise RuntimeError("Missing CLOUDFLARE_URL or CLOUDFLARE_ACCOUNT_ID on the host.")
    bucket = os.environ.get("R2_BUCKET") or "sltp-market-data"
    return endpoint.split("://", 1)[-1], bucket, key_id, secret


def _check_key(key: str) -> str:
    """Accept one archive key, or raise 400. No traversal, no other files."""
    clean = (key or "").strip()
    if not clean or clean.startswith("/") or "\\" in clean or ".." in clean:
        raise HTTPException(400, f"bad key: {key!r}")
    if clean in _META_KEYS:
        return clean
    if clean.startswith("MARKET_DATA/") and clean.endswith(_BUNDLE_SUFFIXES):
        return clean
    raise HTTPException(400, f"not a downloadable archive key: {clean!r}")


def _check_rate(user_id: str) -> None:
    """Cap link minting per user per minute, or raise 429."""
    now = time.monotonic()
    recent = [stamp for stamp in _hits.get(user_id, []) if now - stamp < 60]
    if len(recent) >= LINKS_PER_MINUTE:
        raise HTTPException(429, "too many link requests; slow down")
    recent.append(now)
    _hits[user_id] = recent


def _presign(key: str, expires_in: int = LINK_TTL_S) -> str:
    """A GET link for one key, signed SigV4 in the query string (stdlib only)."""
    host, bucket, key_id, secret = _r2_config()
    now = datetime.now(timezone.utc)
    stamp, datestamp = now.strftime("%Y%m%dT%H%M%SZ"), now.strftime("%Y%m%d")
    credential = f"{key_id}/{datestamp}/auto/s3/aws4_request"
    params = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Credential": credential,
        "X-Amz-Date": stamp,
        "X-Amz-Expires": str(expires_in),
        "X-Amz-SignedHeaders": "host",
    }
    path = "/" + "/".join(quote(part, safe="") for part in f"{bucket}/{key}".split("/"))
    canonical_qs = "&".join(f"{name}={quote(value, safe='')}"
                            for name, value in sorted(params.items()))
    canonical = "\n".join(["GET", path, canonical_qs, f"host:{host}", "", "host",
                           "UNSIGNED-PAYLOAD"])
    scope = f"{datestamp}/auto/s3/aws4_request"
    to_sign = ("AWS4-HMAC-SHA256\n" + stamp + "\n" + scope + "\n"
               + hashlib.sha256(canonical.encode()).hexdigest())

    def _sign(k: bytes, msg: str) -> bytes:
        return hmac.new(k, msg.encode(), hashlib.sha256).digest()

    signing = _sign(_sign(_sign(_sign(b"AWS4" + secret.encode(), datestamp),
                                          "auto"), "s3"), "aws4_request")
    signature = hmac.new(signing, to_sign.encode(), hashlib.sha256).hexdigest()
    return f"https://{host}{path}?{canonical_qs}&X-Amz-Signature={signature}"


# -------- Route --------
@router.get("/link")
def data_link(key: str = Query(..., description="Archive key, e.g. META/manifest.json"),
              user: dict = Depends(get_current_user)) -> dict:
    """Check the login, then hand back one signed download link (~300 bytes).

    401 means the token is missing or bad (log in again). 503 means R2 keys
    are not set on the host. Anything else missing is the caller's key.
    """
    clean = _check_key(key)
    _check_rate(str(user.get("id") or "anon"))
    try:
        url = _presign(clean)
    except RuntimeError as exc:
        raise HTTPException(503, str(exc)) from exc
    return {"url": url, "expires_in": LINK_TTL_S}
