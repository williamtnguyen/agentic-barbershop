"""Texts to and from clients, through AWS End User Messaging SMS.

Square's own client texts are turned off; the shop's texts go out from its own number
here. Only clients who agreed (the "Text consent" field on their Square profile) get
appointment texts, and AWS keeps the opt-out list: anyone who replies STOP is never
texted again until they reply START, whatever this code asks for.

Replies come in through an SNS topic (see `handle_inbound`) and are forwarded to the
owner's own phone.
"""

import json
import logging
from typing import Any, Protocol

from agent_service.settings import Settings
from agent_service.square.backend import BookingBackend
from agent_service.square.client import normalize_phone

logger = logging.getLogger(__name__)

# Replies AWS acts on by itself. An opt-out word is still forwarded, with a note, since
# "Cancel" may well mean the appointment; HELP and START are answered by AWS.
OPT_OUT_WORDS = frozenset(
    {"STOP", "STOPALL", "UNSUBSCRIBE", "CANCEL", "END", "QUIT", "OPTOUT", "OPT-OUT"}
)
NOT_FORWARDED = frozenset({"HELP", "START", "UNSTOP"})
# A forwarded text stays a few SMS segments long at most.
MAX_FORWARDED = 480


class TextingError(Exception):
    """A text couldn't be sent for a reason other than the client opting out."""


class NotTextable(TextingError):
    """The number isn't a US (+1) number, and the shop only texts those."""


def textable(phone: str) -> bool:
    """Whether the shop texts this number: US (+1) numbers only. The toll-free number can
    reach other countries, and international routes are where SMS fraud runs up bills."""
    try:
        number = normalize_phone(phone)
    except ValueError:
        return False
    return number.startswith("+1") and len(number) == 12


def _us_number(to: str) -> str:
    if not textable(to):
        raise NotTextable(f"not a US number: {to!r}")
    return normalize_phone(to)


class Texter(Protocol):
    def send(self, to: str, body: str) -> bool:
        """Text `to` (any US format). False when they've opted out, so nothing was sent."""
        ...


class AwsTexter:
    def __init__(self, origination_identity: str, configuration_set: str = "", client: Any = None):
        if client is None:
            import boto3

            client = boto3.client("pinpoint-sms-voice-v2")
        self._client = client
        self._origination = origination_identity
        self._configuration_set = configuration_set

    def send(self, to: str, body: str) -> bool:
        from botocore.exceptions import ClientError

        request = {
            "DestinationPhoneNumber": _us_number(to),
            "OriginationIdentity": self._origination,
            "MessageBody": body,
            "MessageType": "TRANSACTIONAL",
        }
        if self._configuration_set:
            request["ConfigurationSetName"] = self._configuration_set
        try:
            self._client.send_text_message(**request)
        except ClientError as error:
            if error.response.get("Reason") == "DESTINATION_PHONE_NUMBER_OPTED_OUT":
                return False
            raise TextingError(
                error.response.get("Error", {}).get("Message", str(error))
            ) from error
        return True


class FakeTexter:
    """Keeps texts in memory (tests) and prints them (local development)."""

    def __init__(self, echo: bool = False):
        self.sent: list[tuple[str, str]] = []
        self.opted_out: set[str] = set()
        self._echo = echo

    def send(self, to: str, body: str) -> bool:
        to = _us_number(to)
        if to in self.opted_out:
            return False
        self.sent.append((to, body))
        if self._echo:
            print(f"[text to {to}] {body}")
        return True


def build_texter(settings: Settings) -> Texter | None:
    """The configured texter, or None while texting is off (no number set up yet)."""
    if settings.texting_mode == "fake":
        return FakeTexter(echo=True)
    if settings.texting_mode == "aws" and settings.sms_origination_identity:
        return AwsTexter(settings.sms_origination_identity, settings.sms_configuration_set)
    return None


def _pretty(phone: str) -> str:
    digits = phone.removeprefix("+1")
    if len(digits) != 10:
        return phone
    return f"({digits[:3]}) {digits[3:6]}-{digits[6:]}"


def handle_inbound(
    message: dict, texter: Texter, backend: BookingBackend, owner_mobile: str
) -> bool:
    """A client texted the shop's number: forward it to the owner, named if they're a client.

    Returns whether anything was forwarded. HELP and START are left to AWS, and
    the owner's own texts to the number aren't bounced back to them.
    """
    sender = message.get("originationNumber", "")
    body = (message.get("messageBody") or "").strip()
    if not sender or not body or not owner_mobile:
        return False
    word = body.upper().rstrip(".!")
    if word in NOT_FORWARDED:
        return False
    if normalize_phone(sender) == normalize_phone(owner_mobile):
        return False

    try:
        customer = backend.find_customer_by_phone(sender)
    except Exception:
        logger.exception("looking up who texted failed")
        customer = None
    who = f"{customer.display_name} {_pretty(sender)}" if customer else _pretty(sender)
    if len(body) > MAX_FORWARDED:
        body = body[: MAX_FORWARDED - 1] + "…"
    note = (
        f"\n(Replying {word} opts them out of texts until they reply START.)"
        if word in OPT_OUT_WORDS
        else ""
    )
    return texter.send(owner_mobile, f"Text from {who}:\n{body}{note}")


def inbound_messages(event: dict) -> list[dict]:
    """The texts in an SNS event from the two-way channel."""
    messages = []
    for record in event.get("Records", []):
        try:
            messages.append(json.loads(record["Sns"]["Message"]))
        except (KeyError, TypeError, json.JSONDecodeError):
            logger.warning("skipping an SNS record that isn't an inbound text")
    return messages
