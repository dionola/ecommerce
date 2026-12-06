from app.config import Settings, settings


def test_defaults_match_local_development() -> None:
    assert settings.cms_url == "http://localhost:3000"
    assert settings.client_url == "http://localhost:5173"
    assert settings.aws_region == "ap-southeast-1"
    assert settings.use_mock_llm is True
    assert settings.request_timeout_seconds == 12.0
    assert settings.max_message_length == 2000


def test_settings_can_be_overridden_for_tests() -> None:
    overridden = Settings(
        _env_file=None,
        use_mock_llm=False,
        bedrock_model_id="test-model",
        max_message_length=10,
    )
    assert overridden.use_mock_llm is False
    assert overridden.bedrock_model_id == "test-model"
    assert overridden.max_message_length == 10
