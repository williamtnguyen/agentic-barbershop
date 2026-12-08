from types import SimpleNamespace as NS
from unittest.mock import MagicMock, patch

import pytest
from square.core.api_error import ApiError
from square.environment import SquareEnvironment

from agent_service.settings import Settings
from agent_service.square import authorize
from agent_service.square.client import (
    OAUTH_SCOPES,
    SquareError,
    SquareGateway,
    refreshed_access_token,
)


def test_asks_for_buyer_level_writes_only():
    # Seller-level writes (APPOINTMENTS_ALL_WRITE) need Appointments Plus; the free plan
    # takes buyer-level writes, and still lets the app read the whole calendar.
    assert "APPOINTMENTS_WRITE" in OAUTH_SCOPES
    assert "APPOINTMENTS_ALL_READ" in OAUTH_SCOPES
    assert "APPOINTMENTS_ALL_WRITE" not in OAUTH_SCOPES


def test_trades_the_refresh_token_for_an_access_token():
    client = MagicMock()
    client.o_auth.obtain_token.return_value = NS(access_token="EAAA-fresh")
    token = refreshed_access_token("app", "secret", "refresh", SquareEnvironment.SANDBOX, client)
    assert token == "EAAA-fresh"
    client.o_auth.obtain_token.assert_called_once_with(
        client_id="app", client_secret="secret", grant_type="refresh_token", refresh_token="refresh"
    )


def test_a_refused_refresh_token_says_to_authorize_again():
    client = MagicMock()
    client.o_auth.obtain_token.side_effect = ApiError(status_code=401, body={"errors": []})
    with pytest.raises(SquareError, match="Authorize again"):
        refreshed_access_token("app", "secret", "refresh", SquareEnvironment.SANDBOX, client)
    with pytest.raises(SquareError, match="SQUARE_APPLICATION_ID"):
        refreshed_access_token("", "", "refresh", SquareEnvironment.SANDBOX, client)


def settings(**values):
    return Settings(_env_file=None, square_mode="live", **values)


def test_the_refresh_token_wins_over_the_personal_token():
    with (
        patch("agent_service.square.client.refreshed_access_token", return_value="EAAA-oauth"),
        patch("agent_service.square.client.resolve_location_id", return_value="L1"),
        patch("agent_service.square.client.Square") as square,
    ):
        SquareGateway.from_settings(
            settings(
                square_access_token="EAAA-personal",
                square_application_id="app",
                square_application_secret="secret",
                square_refresh_token="refresh",
            )
        )
        assert square.call_args.kwargs["token"] == "EAAA-oauth"

        SquareGateway.from_settings(settings(square_access_token="EAAA-personal"))
        assert square.call_args.kwargs["token"] == "EAAA-personal"


def test_the_authorize_link_asks_for_those_permissions():
    url = authorize.authorize_url("sq0idp-app", "st8", "production")
    assert url.startswith("https://connect.squareup.com/oauth2/authorize?")
    assert "client_id=sq0idp-app" in url and "state=st8" in url and "session=false" in url
    assert "APPOINTMENTS_WRITE" in url and "APPOINTMENTS_ALL_WRITE" not in url


def test_reads_the_code_from_the_address_square_sends_back():
    back = "https://d1.cloudfront.net/?code=sq0cgp-abc&response_type=code&state=st8"
    assert authorize.code_from_redirect(back, "st8") == "sq0cgp-abc"
    with pytest.raises(ValueError, match="different attempt"):
        authorize.code_from_redirect(back, "other")
    with pytest.raises(ValueError, match="didn't authorize"):
        authorize.code_from_redirect(
            "https://d1.cloudfront.net/?error=access_denied&error_description=user+denied&state=st8",
            "st8",
        )


def test_saves_the_connection_to_parameter_store(capsys):
    ssm = MagicMock()
    authorize.save(ssm, "app", "secret", "refresh")
    saved = {
        c.kwargs["Name"]: (c.kwargs["Value"], c.kwargs["Type"])
        for c in ssm.put_parameter.call_args_list
    }
    assert saved == {
        "/agentic-barbershop/SQUARE_APPLICATION_ID": ("app", "String"),
        "/agentic-barbershop/SQUARE_APPLICATION_SECRET": ("secret", "SecureString"),
        "/agentic-barbershop/SQUARE_REFRESH_TOKEN": ("refresh", "SecureString"),
    }
    assert "secret" not in capsys.readouterr().out.replace("SECRET", "")
