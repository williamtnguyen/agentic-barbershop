"""The owner's admin password, kept as a salted, slow hash rather than as itself.

ADMIN_PASSWORD_HASH holds `scrypt$N$r$p$salt$hash` (salt and hash in URL-safe base64): a
random 16-byte salt and scrypt, a memory-hard hash, so a leaked setting is costly to guess
from even with a fast computer. Sign-in hashes what's typed the same way and compares in
constant time. ADMIN_PASSWORD (the password itself) still works where no hash is set.

Make a hash (it asks twice and shows nothing):

    uv run python -m agent_service.admin_password

It prints only the hash, so it can go straight into Parameter Store (docs/AWS.md).
"""

import base64
import getpass
import hashlib
import hmac
import secrets
import sys

MIN_LENGTH = 12
N, R, P = 2**15, 8, 1  # about 32 MB and a tenth of a second per try
DKLEN = 32


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _scrypt(password: str, salt: bytes, n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(
        password.encode(), salt=salt, n=n, r=r, p=p, dklen=DKLEN, maxmem=128 * 1024 * 1024
    )


def hash_password(password: str) -> str:
    if len(password) < MIN_LENGTH:
        raise ValueError(f"Use at least {MIN_LENGTH} characters.")
    salt = secrets.token_bytes(16)
    return f"scrypt${N}${R}${P}${_b64(salt)}${_b64(_scrypt(password, salt, N, R, P))}"


def is_hash(text: str) -> bool:
    parts = text.split("$")
    return len(parts) == 6 and parts[0] == "scrypt" and all(x.isdigit() for x in parts[1:4])


def verify(password: str, stored: str) -> bool:
    """Whether `password` is the one `stored` was made from. False for anything malformed."""
    if not is_hash(stored) or len(password) > 200:
        return False
    _, n, r, p, salt, expected = stored.split("$")
    try:
        actual = _scrypt(password, _unb64(salt), int(n), int(r), int(p))
        return hmac.compare_digest(actual, _unb64(expected))
    except (ValueError, MemoryError):
        return False


def main() -> int:
    first = getpass.getpass("New admin password (12+ characters): ")
    if len(first) < MIN_LENGTH:
        print(f"Too short: use at least {MIN_LENGTH} characters.", file=sys.stderr)
        return 1
    if getpass.getpass("Again: ") != first:
        print("Those didn't match.", file=sys.stderr)
        return 1
    print(hash_password(first))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
