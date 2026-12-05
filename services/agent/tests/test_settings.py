def test_finds_the_repo_env_from_any_folder():
    from agent_service.settings import REPO_ENV

    # services/agent/src/agent_service/settings.py -> the repo root, where dev.sh keeps .env
    assert (REPO_ENV.parent / "scripts" / "dev.sh").exists()
    assert REPO_ENV.name == ".env"
