"""Connect the app to your Square account with limited permissions, once.

    uv run --package agent-service python -m agent_service.square.authorize [--profile beta]

Square's free Appointments plan refuses bookings written with a personal access token
("Merchant subscription does not support write operations"): that token has full,
"seller-level" permissions, which need Appointments Plus. Bookings written with
"buyer-level" permissions work on the free plan, so the app asks for exactly those (and
for reading the whole calendar, which the free plan allows) through Square's OAuth:

1. You approve the app on Square's page, as the owner of your own account.
2. Square sends you back to the app's Redirect URL with a one-time code.
3. This script trades the code for a refresh token and saves it, with the app's ID and
   secret, to the account's Parameter Store. The deployed app turns the refresh token into
   a fresh access token each time it starts; nothing needs renewing by hand.

Before running it, in the Square Developer Console → your app → Production → OAuth, set
the Redirect URL to your site's address (SITE_URL), and copy the Application ID and
Application secret from that page.
"""

import argparse
import getpass
import os
import secrets
import sys
from typing import Any
from urllib.parse import parse_qs, urlencode, urlparse

from square import Square
from square.core.api_error import ApiError
from square.environment import SquareEnvironment

from agent_service.square.client import OAUTH_SCOPES

PARAMETER_PATH = "/agentic-barbershop"
AUTHORIZE_URLS = {
    "production": "https://connect.squareup.com/oauth2/authorize",
    "sandbox": "https://connect.squareupsandbox.com/oauth2/authorize",
}


def authorize_url(application_id: str, state: str, environment: str = "production") -> str:
    """Square's page where the owner approves the app's permissions."""
    query = urlencode(
        {
            "client_id": application_id,
            "scope": " ".join(OAUTH_SCOPES),
            "session": "false",
            "state": state,
        }
    )
    return f"{AUTHORIZE_URLS[environment]}?{query}"


def code_from_redirect(redirected: str, state: str) -> str:
    """The one-time code from the address Square sent the browser back to."""
    query = parse_qs(urlparse(redirected.strip()).query)
    if "error" in query:
        detail = query.get("error_description", query["error"])[0]
        raise ValueError(f"Square didn't authorize the app: {detail}")
    if query.get("state", [""])[0] != state:
        raise ValueError(
            "That address is from a different attempt (its state doesn't match). "
            "Open the link printed above and copy the address it lands on."
        )
    codes = query.get("code")
    if not codes:
        raise ValueError("No code in that address. Copy the whole address from the browser.")
    return codes[0]


def exchange_code(client: Any, application_id: str, secret: str, code: str, redirect: str) -> Any:
    return client.o_auth.obtain_token(
        client_id=application_id,
        client_secret=secret,
        grant_type="authorization_code",
        code=code,
        redirect_uri=redirect,
    )


def save(ssm: Any, application_id: str, secret: str, refresh_token: str) -> None:
    for name, value, kind in (
        ("SQUARE_APPLICATION_ID", application_id, "String"),
        ("SQUARE_APPLICATION_SECRET", secret, "SecureString"),
        ("SQUARE_REFRESH_TOKEN", refresh_token, "SecureString"),
    ):
        ssm.put_parameter(Name=f"{PARAMETER_PATH}/{name}", Value=value, Type=kind, Overwrite=True)
        print(f"saved {name}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--profile", default="beta", help="AWS profile to save to (beta)")
    parser.add_argument("--environment", choices=["production", "sandbox"], default="production")
    args = parser.parse_args(argv)

    application_id = (
        os.environ.get("SQUARE_APPLICATION_ID")
        or input("Application ID (Developer Console → your app → Production → OAuth): ").strip()
    )
    secret = (
        os.environ.get("SQUARE_APPLICATION_SECRET")
        or getpass.getpass(
            "Application secret (same page; hidden, saved only to Parameter Store): "
        ).strip()
    )
    redirect = input("Redirect URL exactly as set on that page (your SITE_URL): ").strip()
    if not (application_id and secret and redirect):
        print("All three are needed.")
        return 1

    state = secrets.token_urlsafe(16)
    print(
        "\n1. Open this link while signed in to Square as the owner, and click Allow:\n\n"
        f"{authorize_url(application_id, state, args.environment)}\n\n"
        "2. Your site opens. Copy the whole address from the browser's address bar "
        "(it contains ?code=...)."
    )
    try:
        code = code_from_redirect(input("\nPaste that address: "), state)
    except ValueError as error:
        print(error)
        return 1

    environment = (
        SquareEnvironment.PRODUCTION
        if args.environment == "production"
        else SquareEnvironment.SANDBOX
    )
    try:
        tokens = exchange_code(
            Square(environment=environment), application_id, secret, code, redirect
        )
        profile = Square(token=tokens.access_token, environment=environment)
        booking_profile = profile.bookings.get_business_profile().business_booking_profile
    except ApiError as error:
        print(f"Square said no: {error.body or error}")
        return 1
    if not tokens.refresh_token:
        print("Square returned no refresh token. Check the app uses the code flow, then retry.")
        return 1
    seller_writes = getattr(booking_profile, "support_seller_level_writes", None)
    print(
        f"\nConnected. Seller-level writes on this plan: {seller_writes} "
        "(False is expected on the free plan; the app books with buyer-level permissions)."
    )

    import boto3

    save(
        boto3.Session(profile_name=args.profile).client("ssm"),
        application_id,
        secret,
        tokens.refresh_token,
    )
    print(
        "\nDone. Reload the app so it picks these up (the reload loop in the deploy SOP), "
        "then book a test appointment."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
