"""HTTP entry point for the agent service."""

import logging
import threading
from collections.abc import Callable
from typing import TYPE_CHECKING

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, field_validator

from agent_service import __version__
from agent_service.admin_api import router as admin_router
from agent_service.agents.cards import Card, latest_per_type
from agent_service.agents.suggestions import MAX_TURNS, Suggestion, Turn, suggest_replies
from agent_service.booking import Clock, utc_now
from agent_service.booking_api import Human
from agent_service.booking_api import router as booking_router
from agent_service.chat_session import AgentFactory, ChatState, ChatTurn, run_chat
from agent_service.consult_api import photos_router as consult_photos_router
from agent_service.consult_api import router as consult_router
from agent_service.human import FAILED as HUMAN_FAILED
from agent_service.human import PASS_TTL, Verifier, issue_pass, siteverify
from agent_service.instagram import (
    Http,
    MemoryTokenStore,
    MetaApp,
    S3TokenStore,
    TokenStore,
    UrllibHttp,
)
from agent_service.leaderboard import freeze
from agent_service.leaderboard_store import MemoryStore, S3Store, Store
from agent_service.payments import UnpaidPolicy
from agent_service.payments_api import (
    CALLS_PER_MINUTE,
    FAILURES_PER_MINUTE,
    KeyStore,
    MemoryKeyStore,
    RateLimiter,
    S3KeyStore,
)
from agent_service.payments_api import router as payments_api_router
from agent_service.settings import get_settings
from agent_service.square.backend import BookingBackend
from agent_service.square_webhook import router as square_webhook_router
from agent_service.square_webhook import webhook_url
from agent_service.style_photos import MemoryPhotoStore, PhotoStore, S3PhotoStore
from agent_service.timing import add_timing
from agent_service.usage import CHAT_PAUSED, record_model_call
from agent_service.verification import verification_key
from agent_service.visits_api import router as visits_router
from agent_service.wiring import build_backend, build_model

if TYPE_CHECKING:
    from strands.models import Model

logger = logging.getLogger(__name__)


# The browser may send more history than the agent uses (chat_session.MAX_HISTORY).
MAX_HISTORY_SENT = 60


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    # The conversation before this message, oldest first, and the state from the last
    # reply. Chat is stateless on the server (see chat_session).
    history: list[ChatTurn] = Field(default_factory=list, max_length=MAX_HISTORY_SENT)
    state: ChatState | None = None
    # No phone number here: anyone can call this endpoint, so a number they type isn't
    # proof of who they are. Channels that verify the sender (SMS) pass it internally.

    @field_validator("message")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("message is blank")
        return value


class ChatResponse(BaseModel):
    reply: str
    state: ChatState  # send back with the next message
    # Exact details from Square to show under the reply: services, open times, a booking.
    cards: list[Card] = Field(default_factory=list)


class HumanRequest(BaseModel):
    token: str = Field(min_length=1, max_length=4096)


class HumanPass(BaseModel):
    model_config = {"populate_by_name": True}

    # False when the bot check is off: send requests without a pass.
    required: bool
    pass_: str | None = Field(None, alias="pass", serialization_alias="pass")
    expires_in: int | None = None


class SuggestionsRequest(BaseModel):
    turns: list[Turn] = Field(min_length=1, max_length=MAX_TURNS)


class SuggestionsResponse(BaseModel):
    suggestions: list[Suggestion]


def create_app(
    front_desk: AgentFactory | None = None,
    backend: BookingBackend | None = None,
    clock: Clock = utc_now,
    owner_desk: AgentFactory | None = None,
    admin_password: str | None = None,
    admin_password_hash: str | None = None,
    consult_model: "Model | None" = None,
    suggestions_model: "Model | None" = None,
    verification_key_bytes: bytes | None = None,
    square_webhook: tuple[str, str] | None = None,
    unpaid_policy: UnpaidPolicy | None = None,
    ai_paused: bool | None = None,
    turnstile_secret: str | None = None,
    turnstile_verify: Verifier = siteverify,
    leaderboard_store: Store | None = None,
    photo_store: PhotoStore | None = None,
    meta_app: MetaApp | None = None,
    instagram_http: Http | None = None,
    leaderboard_rebuild: Callable[[], None] | None = None,
) -> FastAPI:
    """Build the app. Anything not passed in is built from settings on first use.

    The chat agents and the booking API share one Square backend, so bookings made in
    either place are visible to both (this matters for the in-memory practice shop).
    """
    app = FastAPI(title="agentic-barbershop agent service", version=__version__)
    add_timing(app)  # Server-Timing on every response: Square's share, ours, a cold start
    app.state.backend = backend
    app.state.clock = clock

    def get_backend() -> BookingBackend:
        if app.state.backend is None:
            app.state.backend = build_backend(get_settings())
        return app.state.backend

    app.state.get_backend = get_backend

    def get_unpaid_policy() -> UnpaidPolicy:
        if app.state.unpaid_policy is None:
            app.state.unpaid_policy = UnpaidPolicy.from_settings(get_settings())
        return app.state.unpaid_policy

    app.state.unpaid_policy = unpaid_policy
    app.state.get_unpaid_policy = get_unpaid_policy

    def is_ai_paused() -> bool:
        """AI_PAUSED, set by the usage alarm (usage.py); read once per cold start."""
        if app.state.ai_paused is None:
            app.state.ai_paused = get_settings().ai_paused
        return app.state.ai_paused

    app.state.ai_paused = ai_paused
    app.state.is_ai_paused = is_ai_paused

    def get_turnstile_secret() -> str:
        """TURNSTILE_SECRET_KEY; empty turns the bot check off (human.py)."""
        if app.state.turnstile_secret is None:
            app.state.turnstile_secret = get_settings().turnstile_secret_key
        return app.state.turnstile_secret

    app.state.turnstile_secret = turnstile_secret
    app.state.get_turnstile_secret = get_turnstile_secret

    def get_verification_key() -> bytes:
        if app.state.verification_key is None:
            app.state.verification_key = verification_key(get_settings())
        return app.state.verification_key

    app.state.verification_key = verification_key_bytes
    app.state.get_verification_key = get_verification_key

    def get_leaderboard_store() -> Store:
        """The leaderboard's saved counts: S3 when deployed (DATA_BUCKET), else memory."""
        if app.state.leaderboard_store is None:
            bucket = get_settings().data_bucket
            app.state.leaderboard_store = S3Store(bucket) if bucket else MemoryStore()
        return app.state.leaderboard_store

    app.state.leaderboard_store = leaderboard_store
    app.state.get_leaderboard_store = get_leaderboard_store

    def start_leaderboard_rebuild() -> None:
        """Recount the leaderboard from scratch, in the background: deployed, the
        leaderboard job function does it; locally, a thread."""
        if leaderboard_rebuild is not None:
            leaderboard_rebuild()
            return
        job = get_settings().leaderboard_job_function
        if job:
            import boto3

            boto3.client("lambda").invoke(
                FunctionName=job, InvocationType="Event", Payload=b'{"rebuild": true}'
            )
            return
        threading.Thread(
            target=freeze,
            args=(get_backend(), get_leaderboard_store(), clock),
            kwargs={"rebuild": True},
            daemon=True,
        ).start()

    app.state.start_leaderboard_rebuild = start_leaderboard_rebuild

    def get_photo_store() -> PhotoStore:
        """Style photos: the data bucket when deployed (DATA_BUCKET), else memory."""
        if app.state.photo_store is None:
            bucket = get_settings().data_bucket
            app.state.photo_store = S3PhotoStore(bucket) if bucket else MemoryPhotoStore()
        return app.state.photo_store

    app.state.photo_store = photo_store
    app.state.get_photo_store = get_photo_store

    app.state.instagram_tokens = None
    app.state.instagram_http = instagram_http or UrllibHttp()

    def get_meta_app() -> MetaApp:
        if meta_app is not None:
            return meta_app
        settings = get_settings()
        return MetaApp(
            settings.meta_app_id,
            settings.meta_app_secret,
            settings.instagram_config_id,
            settings.site_url,
        )

    app.state.get_meta_app = get_meta_app

    def get_instagram_tokens() -> TokenStore:
        """Where the Instagram connection is kept: the data bucket, else memory."""
        if app.state.instagram_tokens is None:
            bucket = get_settings().data_bucket
            app.state.instagram_tokens = S3TokenStore(bucket) if bucket else MemoryTokenStore()
        return app.state.instagram_tokens

    app.state.get_instagram_tokens = get_instagram_tokens

    app.state.payments_key_store = None

    def get_payments_key_store() -> KeyStore:
        """The payments API key's hash: the data bucket, else memory."""
        if app.state.payments_key_store is None:
            bucket = get_settings().data_bucket
            app.state.payments_key_store = S3KeyStore(bucket) if bucket else MemoryKeyStore()
        return app.state.payments_key_store

    app.state.get_payments_key_store = get_payments_key_store
    app.state.payments_calls = RateLimiter(CALLS_PER_MINUTE)
    app.state.payments_failures = RateLimiter(FAILURES_PER_MINUTE)

    def get_consult_model() -> "Model":
        if app.state.consult_model is None:
            app.state.consult_model = build_model(get_settings())
        return app.state.consult_model

    app.state.consult_model = consult_model
    app.state.get_consult_model = get_consult_model

    def get_suggestions_model() -> "Model":
        if app.state.suggestions_model is None:
            settings = get_settings()
            app.state.suggestions_model = build_model(settings, settings.suggestions_model_id)
        return app.state.suggestions_model

    app.state.suggestions_model = suggestions_model

    def get_chat_model() -> "Model":
        if app.state.chat_model is None:
            app.state.chat_model = build_model(get_settings())
        return app.state.chat_model

    app.state.chat_model = None

    def get_owner_desk() -> AgentFactory:
        if app.state.owner_desk is None:
            # The agents (and Strands) load on first use, so other requests start faster.
            from agent_service.agents.owner_desk import owner_factory

            app.state.owner_desk = owner_factory(get_backend(), get_settings(), get_chat_model())
        return app.state.owner_desk

    app.state.owner_desk = owner_desk
    app.state.get_owner_desk = get_owner_desk
    app.state.get_admin_password = lambda: (
        admin_password if admin_password is not None else get_settings().admin_password
    )
    app.state.get_admin_password_hash = lambda: (
        admin_password_hash
        if admin_password_hash is not None
        else get_settings().admin_password_hash
    )

    def get_front_desk() -> AgentFactory:
        if app.state.front_desk is None:
            from agent_service.agents.front_desk import front_desk_factory

            app.state.front_desk = front_desk_factory(
                get_backend(), get_settings(), get_chat_model(), get_verification_key()
            )
        return app.state.front_desk

    app.state.front_desk = front_desk

    app.include_router(booking_router)
    app.include_router(admin_router)
    app.include_router(payments_api_router)
    app.include_router(consult_router)
    app.include_router(consult_photos_router)
    app.include_router(square_webhook_router)
    app.include_router(visits_router)

    def get_square_webhook() -> tuple[str, str]:
        if square_webhook is not None:
            return square_webhook
        settings = get_settings()
        return settings.square_webhook_signature_key, webhook_url(settings.site_url)

    app.state.get_square_webhook = get_square_webhook

    @app.get("/", include_in_schema=False)
    def root(request: Request) -> RedirectResponse:
        """The API has no page of its own; send people to its interactive docs."""
        return RedirectResponse(f"{request.scope.get('root_path', '')}/docs")

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    @app.post("/human")
    def human(body: HumanRequest, request: Request) -> HumanPass:
        """Trade a solved Turnstile token for a pass the protected endpoints accept."""
        secret = get_turnstile_secret()
        if not secret:
            return HumanPass(required=False)
        forwarded = request.headers.get("x-forwarded-for", "")
        ip = forwarded.split(",")[0].strip() or (request.client.host if request.client else None)
        if not turnstile_verify(secret, body.token, ip):
            raise HTTPException(403, HUMAN_FAILED)
        return HumanPass(
            required=True,
            pass_=issue_pass(get_verification_key(), app.state.clock()),
            expires_in=int(PASS_TTL.total_seconds()),
        )

    @app.post("/chat", dependencies=[Human])
    async def chat(body: ChatRequest) -> ChatResponse:
        if is_ai_paused():
            raise HTTPException(503, CHAT_PAUSED)
        record_model_call("chat")
        try:
            reply, context = await run_chat(
                get_front_desk(), body.message, body.history, body.state
            )
        except Exception as error:
            logger.exception("chat failed")
            raise HTTPException(502, "The assistant couldn't respond. Try again.") from error
        return ChatResponse(reply=reply, state=context.state, cards=latest_per_type(context.cards))

    @app.post("/chat/suggestions", dependencies=[Human])
    def chat_suggestions(body: SuggestionsRequest) -> SuggestionsResponse:
        """Short replies the client can tap next, from the latest turns."""
        if is_ai_paused():
            return SuggestionsResponse(suggestions=[])
        record_model_call("suggestions")
        try:
            return SuggestionsResponse(
                suggestions=suggest_replies(get_suggestions_model(), body.turns)
            )
        except Exception:
            logger.exception("suggestions failed")
            raise HTTPException(502, "No suggestions right now.") from None

    return app


app = create_app()
