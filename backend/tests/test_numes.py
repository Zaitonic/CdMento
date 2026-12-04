import json

import httpx
import pytest

from backend.config import Settings
from backend.ai import AIService
from backend.providers.gateway import Gateway, parse_json_object
from backend.repository import Repository
from backend.schemas import GroundedAnswer
from backend.services import Services


def settings(tmp_path, **overrides):
    values = {
        "_env_file": None,
        "data_dir": tmp_path,
        "worker_enabled": False,
        "numes_api_key": "numes-test-secret",
        "numes_base_url": "https://api.numes.ai/api/v1///",
        "numes_model": "deepseek/deepseek-v4.1-flash:free",
        "ai_free_tier_confirmed": True,
    }
    values.update(overrides)
    return Settings(**values)


def valid_answer():
    return {
        "answer": "Variables store values.",
        "source_ids": ["source-1"],
        "citations": [
            {
                "source_id": "source-1",
                "page": 1,
                "section": None,
                "quote": "Variables store values.",
            }
        ],
    }


def stream_response(content):
    events = [
        {"choices": [{"delta": {"content": content}, "finish_reason": None}]},
        {"choices": [{"delta": {}, "finish_reason": "stop"}]},
        {"choices": [], "usage": {"total_tokens": 15}},
    ]
    body = "".join(f"data: {json.dumps(event)}\n\n" for event in events)
    return httpx.Response(
        200,
        headers={"content-type": "text/event-stream"},
        content=(body + "data: [DONE]\n\n").encode(),
    )


def test_numes_provider_order_and_streaming_structured_output(tmp_path):
    calls = []

    def handler(request):
        calls.append(request)
        return stream_response(
            '<think>internal reasoning</think>```json\n'
            + json.dumps(valid_answer())
            + "\n```"
        )

    cfg = settings(
        tmp_path,
        groq_api_key="groq-test-secret",
        ai_provider_order="groq,openrouter",
    )
    gateway = Gateway(cfg, Repository(tmp_path), httpx.MockTransport(handler))
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert [provider.name for provider in gateway.providers][:2] == ["numes", "groq"]
    assert result["answer"] == "Variables store values."
    assert result["_ai"] == {
        "provider": "numes",
        "model": "deepseek/deepseek-v4.1-flash:free",
    }
    payload = json.loads(calls[0].content)
    assert calls[0].url == "https://api.numes.ai/api/v1/chat/completions"
    assert calls[0].headers["Authorization"] == "Bearer numes-test-secret"
    assert payload["stream"] is True
    assert payload["response_format"]["type"] == "json_schema"
    assert payload["model"] == "deepseek/deepseek-v4.1-flash:free"
    assert "numes-test-secret" not in json.dumps(result)
    assert "numes-test-secret" not in json.dumps(gateway.status())


def test_free_numes_model_does_not_require_global_provider_confirmation(tmp_path):
    cfg = settings(tmp_path, ai_free_tier_confirmed=False)
    gateway = Gateway(cfg, Repository(tmp_path))

    assert gateway.configured
    assert [provider.name for provider in gateway.providers] == ["numes"]
    status = gateway.status()
    assert status["numes_configured"] is True
    assert status["numes_primary"] is True
    assert status["primary_provider"] == "numes"


@pytest.mark.parametrize("failure", ["429", "503", "timeout"])
def test_numes_provider_failures_fall_back_to_groq(tmp_path, failure):
    calls = []

    def handler(request):
        calls.append(request.url.host)
        if request.url.host == "api.numes.ai":
            if failure == "timeout":
                raise httpx.ReadTimeout("upstream timeout", request=request)
            return httpx.Response(int(failure), headers={"Retry-After": "1"})
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "finish_reason": "stop",
                        "message": {"content": json.dumps(valid_answer())},
                    }
                ]
            },
        )

    cfg = settings(tmp_path, groq_api_key="groq-test-secret")
    gateway = Gateway(cfg, Repository(tmp_path), httpx.MockTransport(handler))
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"]["provider"] == "groq"
    assert calls == ["api.numes.ai", "api.groq.com"]
    assert "numes-test-secret" not in json.dumps(gateway.status())


@pytest.mark.parametrize(
    "model", ["", "deepseek/deepseek-v4.1-flash", "openai/paid-model"]
)
def test_numes_provider_rejects_non_free_model_without_disabling_fallback(
    tmp_path, model
):
    cfg = settings(
        tmp_path,
        numes_model=model,
        groq_api_key="groq-test-secret",
    )
    gateway = Gateway(cfg, Repository(tmp_path))
    assert "numes" not in [provider.name for provider in gateway.providers]
    assert "groq" in [provider.name for provider in gateway.providers]


def test_json_parser_removes_common_reasoning_and_markdown_wrappers():
    result = parse_json_object('<think>private reasoning</think>\n```json\n{"ok":true}\n```')
    assert result == {"ok": True}


def test_mindmap_uses_topic_when_numes_returns_blank_node_label(tmp_path):
    cfg = settings(tmp_path)
    repo = Repository(tmp_path)
    ai = AIService(cfg, repo)

    def complete(schema, system, prompt, validate, max_tokens=None):
        result = {
            "nodes": [{"id": "central", "label": "   ", "source_ids": ["source-1"]}],
            "edges": [],
            "_ai": {"provider": "numes", "model": cfg.numes_model},
        }
        validate(result)
        return result

    ai.gateway.complete = complete
    generated = ai.generate(
        {"kind": "mindmap", "count": 1, "difficulty": "easy", "topic": "Photosynthesis", "pages": None},
        [{"id": "source-1", "name": "Notes", "chunks": [{"section": 1, "text": "Photosynthesis uses light."}]}],
    )

    assert generated["nodes"][0]["label"] == "Photosynthesis"
    assert generated["_ai"]["provider"] == "numes"


def test_generation_cache_key_changes_with_numes_configuration(tmp_path):
    request = {"kind": "mindmap", "topic": "Photosynthesis", "count": 1}
    sources = [{"id": "source-1", "name": "Notes", "checksum": "abc"}]
    first = settings(tmp_path / "first")
    second = settings(tmp_path / "second", numes_model="deepseek/another-free-model:free")
    first_repo, second_repo = Repository(tmp_path / "first"), Repository(tmp_path / "second")

    first_service = Services(first, first_repo, object(), AIService(first, first_repo))
    second_service = Services(second, second_repo, object(), AIService(second, second_repo))

    assert first_service.cache_key(request, sources) != second_service.cache_key(request, sources)
