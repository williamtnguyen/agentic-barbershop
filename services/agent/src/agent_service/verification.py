"""Phone verification: a one-time code texted to the client before a booking goes in.

It proves the person booking holds that phone, so nobody can book (or fill the day) with
someone else's number or a made-up one. Nothing is stored: issuing a code returns a
signed slip with the phone and expiry, and checking the code recomputes the signature.

A code is good for 10 minutes. Guessing is bounded by the API's rate limit: at 5 requests
a second, 10 minutes allows about 3,000 tries at a 6-digit code, a 0.3% chance.
"""

import hashlib
import hmac
import secrets
from datetime import datetime, timedelta
from urllib.parse import urlparse

from agent_service.settings import Settings
from agent_service.square.client import normalize_phone

CODE_TTL = timedelta(minutes=10)


def verification_key(settings: Settings) -> bytes:
    """The signing key: VERIFICATION_SECRET if set, else derived from the Square access
    token (secret, and the same in every Lambda container)."""
    seed = settings.verification_secret or settings.square_access_token or "practice-shop"
    return hmac.new(seed.encode(), b"phone-verification", hashlib.sha256).digest()


def _signature(key: bytes, phone: str, expires: int, code: str) -> str:
    message = f"{normalize_phone(phone)}|{expires}|{code}".encode()
    return hmac.new(key, message, hashlib.sha256).hexdigest()


def issue(key: bytes, phone: str, now: datetime) -> tuple[str, str]:
    """A new code for `phone`, and the slip to check it against: (code, token)."""
    code = f"{secrets.randbelow(1_000_000):06d}"
    expires = int((now + CODE_TTL).timestamp())
    return code, f"{expires}.{_signature(key, phone, expires, code)}"


def check(key: bytes, phone: str, code: str, token: str, now: datetime) -> bool:
    """Whether `code` is the one texted to `phone` for this token, and still fresh."""
    expires_text, _, signature = token.partition(".")
    if not expires_text.isdigit() or not signature:
        return False
    expires = int(expires_text)
    if now.timestamp() > expires:
        return False
    try:
        expected = _signature(key, phone, expires, code.strip())
    except ValueError:  # not a phone number
        return False
    return hmac.compare_digest(expected, signature)


def code_text(shop: str, code: str, site_url: str = "") -> str:
    """The text with the code. The last line lets iPhones offer it on the site's keyboard."""
    body = f"{shop}: {code} is your code to confirm your booking. It expires in 10 minutes."
    host = urlparse(site_url).hostname if site_url else None
    return f"{body}\n\n@{host} #{code}" if host else body


# Once a code checks out in chat, the number stays confirmed for the rest of the chat.
PROOF_TTL = timedelta(minutes=30)


def prove(key: bytes, phone: str, now: datetime) -> str:
    """Signed proof that `phone` was just confirmed with a code."""
    expires = int((now + PROOF_TTL).timestamp())
    return f"{expires}.{_signature(key, phone, expires, 'confirmed')}"


def proven(key: bytes, phone: str, proof: str, now: datetime) -> bool:
    """Whether `proof` (from `prove`) is for `phone` and still fresh."""
    return check(key, phone, "confirmed", proof, now)
