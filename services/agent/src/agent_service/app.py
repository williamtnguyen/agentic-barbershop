"""HTTP entry point for the agent service."""

import logging
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field, field_validator
from strands.models import Model

from agent_service import __version__
from agent_service.admin_api import router as admin_router
from agent_service.agents.suggestions import MAX_TURNS, Suggestion, Turn, suggest_replies
from agent_service.booking import Clock, utc_now
from agent_service.booking_api import router as booking_router
from agent_service.consult_api import router as consult_router
from agent_service.conversations import (
    ConversationStore,
    build_conversation_store,
    build_owner_store,
)
from agent_service.settings import get_settings
from agent_service.square.backend import BookingBackend
from agent_service.verification import verification_key
from agent_service.wiring import build_backend, build_model

logger = logging.getLogger(__name__)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    conversation_id: str | None = Field(default=None, min_length=1, max_length=100)
    # No phone number here: anyone can call this endpoint, so a number they type isn't
    # proof of who they are. Channels that verify the sender (SMS) pass it internally.

    @field_validator("message")
    @classmethod
    def _not_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("message is blank")
        return value


class ChatResponse(BaseModel):
    conversation_id: str
    reply: str


class SuggestionsRequest(BaseModel):
    turns: list[Turn] = Field(min_length=1, max_length=MAX_TURNS)


class SuggestionsResponse(BaseModel):
    suggestions: list[Suggestion]


def create_app(
    store: ConversationStore | None = None,
    backend: BookingBackend | None = None,
    clock: Clock = utc_now,
    owner_store: ConversationStore | None = None,
    admin_password: str | None = None,
    consult_model: Model | None = None,
    suggestions_model: Model | None = None,
    verification_key_bytes: bytes | None = None,
) -> FastAPI:
    """Build the app. Anything not passed in is built from settings on first use.

    The chat agents and the booking API share one Square backend, so bookings made in
    either place are visible to both (this matters for the in-memory practice shop).
    """
    app = FastAPI(title="agentic-barbershop agent service", version=__version__)
    app.state.store = store
    app.state.backend = backend
    app.state.clock = clock

    def get_backend() -> BookingBackend:
        if app.state.backend is None:
            app.state.backend = build_backend(get_settings())
        return app.state.backend

    app.state.get_backend = get_backend

    def get_verification_key() -> bytes:
        if app.state.verification_key is None:
            app.state.verification_key = verification_key(get_settings())
        return app.state.verification_key

    app.state.verification_key = verification_key_bytes
    app.state.get_verification_key = get_verification_key

    def get_consult_model() -> Model:
        if app.state.consult_model is None:
            app.state.consult_model = build_model(get_settings())
        return app.state.consult_model

    app.state.consult_model = consult_model
    app.state.get_consult_model = get_consult_model

    def get_suggestions_model() -> Model:
        if app.state.suggestions_model is None:
            settings = get_settings()
            app.state.suggestions_model = build_model(settings, settings.suggestions_model_id)
        return app.state.suggestions_model

    app.state.suggestions_model = suggestions_model

    def get_owner_store() -> ConversationStore:
        if owner_store is not None:
            return owner_store
        if getattr(app.state, "owner_store", None) is None:
            app.state.owner_store = build_owner_store(get_settings(), get_backend())
        return app.state.owner_store

    app.state.get_owner_store = get_owner_store
    app.state.get_admin_password = lambda: (
        admin_password if admin_password is not None else get_settings().admin_password
    )

    def get_store(request: Request) -> ConversationStore:
        if request.app.state.store is None:
            request.app.state.store = build_conversation_store(get_settings(), get_backend())
        return request.app.state.store

    app.include_router(booking_router)
    app.include_router(admin_router)
    app.include_router(consult_router)

    @app.get("/", include_in_schema=False)
    def root(request: Request) -> RedirectResponse:
        """The API has no page of its own; send people to its interactive docs."""
        return RedirectResponse(f"{request.scope.get('root_path', '')}/docs")

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok", "version": __version__}

    @app.post("/chat")
    async def chat(
        body: ChatRequest, store: Annotated[ConversationStore, Depends(get_store)]
    ) -> ChatResponse:
        try:
            conversation_id, reply = await store.send(
                body.message, conversation_id=body.conversation_id
            )
        except Exception as error:
            logger.exception("chat failed")
            raise HTTPException(502, "The assistant couldn't respond. Try again.") from error
        return ChatResponse(conversation_id=conversation_id, reply=reply)

    @app.post("/chat/suggestions")
    def chat_suggestions(body: SuggestionsRequest) -> SuggestionsResponse:
        """Short replies the client can tap next, from the latest turns."""
        try:
            return SuggestionsResponse(
                suggestions=suggest_replies(get_suggestions_model(), body.turns)
            )
        except Exception:
            logger.exception("suggestions failed")
            raise HTTPException(502, "No suggestions right now.") from None

    return app


app = create_app()
