"""Proof that a person, not a script, is using the site (Cloudflare Turnstile).

The browser solves Turnstile once (invisible for almost everyone) and trades its token at
POST /human for a signed pass good for 30 minutes. The endpoints that cost money or fill
the calendar (chat, reply suggestions, the photo read, booking, booking codes and the
waitlist) require the pass in the X-Human-Pass header. Nothing is stored: the pass is an
expiry and a signature, checked like the booking-code slips (verification.py).

Without TURNSTILE_SECRET_KEY the check is off and every request goes through, as before.
"""

import hashlib
import hmac
import json
import logging
import urllib.parse
import urllib.request
from collections.abc import Callable
from datetime import datetime, timedelta

logger = logging.getLogger(__name__)

SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify"
PASS_TTL = timedelta(minutes=30)
HEADER = "X-Human-Pass"
NEEDED = "Please confirm you're a person: reload the page and try again."
FAILED = "Couldn't confirm you're a person. Reload the page and try again."

# (secret, token, remote_ip) -> whether Cloudflare says the token is good.
Verifier = Callable[[str, str, str | None], bool]


def siteverify(secret: str, token: str, remote_ip: str | None) -> bool:
    """Ask Cloudflare whether `token` came from a solved Turnstile challenge."""
    fields = {"secret": secret, "response": token}
    if remote_ip:
        fields["remoteip"] = remote_ip
    data = urllib.parse.urlencode(fields).encode()
    try:
        with urllib.request.urlopen(SITEVERIFY, data=data, timeout=5) as response:
            result = json.load(response)
    except (OSError, ValueError):
        logger.warning("Turnstile siteverify failed", exc_info=True)
        return False
    if not result.get("success"):
        logger.info("Turnstile said no: %s", result.get("error-codes"))
    return bool(result.get("success"))


def _pass_key(key: bytes) -> bytes:
    return hmac.new(key, b"human-pass", hashlib.sha256).digest()


def _signature(key: bytes, expires: int) -> str:
    return hmac.new(_pass_key(key), f"human|{expires}".encode(), hashlib.sha256).hexdigest()


def issue_pass(key: bytes, now: datetime) -> str:
    expires = int((now + PASS_TTL).timestamp())
    return f"{expires}.{_signature(key, expires)}"


def valid_pass(key: bytes, value: str | None, now: datetime) -> bool:
    expires_text, _, signature = (value or "").partition(".")
    if not expires_text.isdigit() or not signature:
        return False
    expires = int(expires_text)
    if now.timestamp() > expires:
        return False
    return hmac.compare_digest(_signature(key, expires), signature)
