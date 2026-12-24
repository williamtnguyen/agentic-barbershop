"""Runtime configuration, read from environment variables (or a local .env file)."""

from datetime import date
from functools import lru_cache
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEFAULT_BEDROCK_MODEL_ID = "global.anthropic.claude-sonnet-4-6"

# The repo's .env, found from this file, so settings load the same whichever folder a
# command runs in (say, pytest from services/agent). A .env in the current folder wins.
# Deployed, neither exists and settings come from the environment.
_HERE = Path(__file__).resolve()
REPO_ENV = _HERE.parents[4] / ".env" if len(_HERE.parents) > 4 else Path(".env")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=(REPO_ENV, ".env"), extra="ignore")

    # Business
    business_name: str = "the barbershop"
    business_timezone: str = "America/Los_Angeles"

    # Square: "live" calls Square (sandbox or production); "fake" uses an in-memory stand-in
    square_mode: Literal["live", "fake"] = "live"
    square_environment: Literal["sandbox", "production"] = "sandbox"
    square_access_token: str = ""
    # Square's free Appointments plan only accepts bookings written with "buyer-level"
    # permissions, which a personal access token doesn't have. With these set (from
    # `python -m agent_service.square.authorize`), the app trades the refresh token for a
    # fresh, limited access token when it starts, and SQUARE_ACCESS_TOKEN is unused.
    square_application_id: str = ""
    square_application_secret: str = ""
    square_refresh_token: str = ""
    square_location_id: str = ""

    # Model: Claude on Bedrock (default) or the Anthropic API
    model_provider: Literal["bedrock", "anthropic"] = "bedrock"
    aws_profile: str = ""  # named AWS CLI profile; empty = default credential chain
    aws_region: str = "us-west-2"
    # Claude Sonnet 4.6 through Bedrock's global routing. New AWS accounts get a reduced
    # Bedrock access tier that excludes Sonnet 5 and later; see docs/AWS.md part 4.
    bedrock_model_id: str = DEFAULT_BEDROCK_MODEL_ID
    anthropic_api_key: str = ""
    anthropic_model_id: str = "claude-sonnet-5-5"
    # Reply suggestions are a small, quick task: point this at a faster model (a Haiku ID
    # for the provider above) if you have one. Empty uses the main model.
    suggestions_model_id: str = ""

    # Admin page (/admin): the owner's password, 12+ characters. Empty turns admin off.
    admin_password: str = ""
    # The same as a salted scrypt hash (admin_password.py), which is preferred: with it set,
    # ADMIN_PASSWORD is ignored and can be deleted.
    admin_password_hash: str = ""

    # Texting (AWS End User Messaging SMS; docs/TEXTING.md). "off" until the shop's number
    # is registered; "fake" prints texts instead of sending them.
    texting_mode: Literal["off", "fake", "aws"] = "off"
    sms_origination_identity: str = ""  # the shop's number: its ID, ARN or +1 number
    sms_configuration_set: str = ""  # optional, for delivery events
    owner_mobile: str = ""  # the owner's own phone: client replies are forwarded here
    # Signs phone verification slips; empty derives one from the Square access token.
    verification_secret: str = ""
    site_url: str = ""  # the booking site, linked from texts ("https://example.com")
    reminder_hour: int = 10  # local hour the day-before reminders go out
    # Set by the stack's usage alarm when AI calls run away (usage.py): chat, reply
    # suggestions and photo reads answer "paused" until it's deleted. Booking still works.
    ai_paused: bool = False
    # Cloudflare Turnstile's secret key (human.py). With it, chat, booking, booking codes,
    # the waitlist and photo reads need a solved bot check; without it, they don't.
    turnstile_secret_key: str = ""

    # Leaderboard (leaderboard.py): the private bucket that holds its saved counts, and the
    # function that rebuilds them. The stack sets both; empty locally, where counts are
    # kept in memory instead.
    data_bucket: str = ""
    leaderboard_job_function: str = ""
    # The shop's Meta app, for connecting its Instagram and bringing posts onto styles
    # (instagram.py, docs/INSTAGRAM.md): App ID and secret (App settings → Basic) and the
    # Unified login configuration's ID. Any empty: the admin page offers no Instagram.
    meta_app_id: str = ""
    meta_app_secret: str = ""
    instagram_config_id: str = ""
    # How clients pay you, as the day-after payment reminder words it, such as
    # "Venmo @your-name or Zelle (555) 123-4567". Empty sends no payment reminders.
    payment_handles: str = ""
    # How many unpaid earlier cuts a client can owe and still book online (with a
    # heads-up); one more stops online booking. Only cuts from PAYMENTS_TRACKED_FROM on
    # count, the day you started marking payments; until it's set, nothing is checked.
    unpaid_allowed: int = Field(2, ge=0, le=10)
    # How a client who already paid gets it cleared, as the unpaid messages word it, such
    # as "text <your name> or DM @<handle> on Instagram".
    unpaid_contact: str = "DM us on Instagram"
    payments_tracked_from: date | None = None

    @field_validator("payments_tracked_from", mode="before")
    @classmethod
    def _blank_is_unset(cls, value: object) -> object:
        return None if isinstance(value, str) and not value.strip() else value

    waitlist_days: int = Field(21, ge=1, le=31)  # how far ahead full days get a waitlist
    # Square Developer Dashboard → Webhooks → the subscription's signature key. Set, the
    # webhook at SITE_URL/api/square/webhook announces every cancellation.
    square_webhook_signature_key: str = ""

    @field_validator("bedrock_model_id")
    @classmethod
    def _default_when_blank(cls, value: str) -> str:
        # Older .env files have an empty BEDROCK_MODEL_ID= line; treat it as "use the default".
        return value.strip() or DEFAULT_BEDROCK_MODEL_ID

    @property
    def tz(self) -> ZoneInfo:
        return ZoneInfo(self.business_timezone)


@lru_cache
def get_settings() -> Settings:
    return Settings()
