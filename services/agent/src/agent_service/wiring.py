"""Build the model and Square backend from settings."""

from typing import TYPE_CHECKING

from agent_service.settings import Settings
from agent_service.square.backend import BookingBackend
from agent_service.square.cache import CachedBackend
from agent_service.square.client import SquareGateway
from agent_service.square.fake import FakeSquareGateway

if TYPE_CHECKING:
    from strands.models import Model


def build_backend(settings: Settings) -> BookingBackend:
    """Square (or the practice shop), texting clients about their bookings once a texting
    number is set up."""
    from agent_service.appointment_texts import TextingBackend
    from agent_service.texting import build_texter

    # The live shop remembers its service list and availability briefly (square/cache.py).
    square: BookingBackend = (
        FakeSquareGateway(settings.tz)
        if settings.square_mode == "fake"
        else CachedBackend(SquareGateway.from_settings(settings))  # type: ignore[assignment]
    )
    texter = build_texter(settings)
    if texter is None:
        return square
    return TextingBackend(
        square,
        texter,
        settings.business_name,
        settings.site_url,
        waitlist_days=settings.waitlist_days,
        cancellations_by_webhook=bool(settings.square_webhook_signature_key and settings.site_url),
    )  # type: ignore[return-value]


def build_model(settings: Settings, model_id: str = "") -> "Model":
    """The configured model; `model_id` swaps in another model from the same provider."""
    if settings.model_provider == "anthropic":
        from strands.models.anthropic import AnthropicModel

        if not settings.anthropic_api_key:
            raise ValueError("MODEL_PROVIDER=anthropic needs ANTHROPIC_API_KEY")
        return AnthropicModel(
            client_args={"api_key": settings.anthropic_api_key},
            model_id=model_id or settings.anthropic_model_id,
            max_tokens=1024,
        )

    import boto3
    from botocore.exceptions import ProfileNotFound
    from strands.models import BedrockModel

    try:
        session = boto3.Session(
            profile_name=settings.aws_profile or None, region_name=settings.aws_region
        )
    except ProfileNotFound as error:
        raise ValueError(
            f"AWS profile '{settings.aws_profile}' not found. Run `aws configure sso` "
            "or fix AWS_PROFILE."
        ) from error
    return BedrockModel(boto_session=session, model_id=model_id or settings.bedrock_model_id)
