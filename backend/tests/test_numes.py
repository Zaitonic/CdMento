import json

import httpx
import pytest

from fastapi.testclient import TestClient

from backend.config import Settings
from backend.ai import AIService, PROMPT_REVISION, SYSTEM, select_chat_units, source_units
from backend.main import create_app
from backend.providers.gateway import (
    AIUnavailable,
    Gateway,
    OpenAICompatibleClient,
    Provider,
    normalize_structured_output,
    parse_json_object,
)
from backend.repository import Repository
from backend.schemas import CardBatch, ConceptMap, GroundedAnswer, QuizBatch, ReviewerBatch, SearchBrief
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
    assert payload["reasoning"] == {"effort": "none", "exclude": True}
    assert payload["model"] == "deepseek/deepseek-v4.1-flash:free"
    assert len(calls[0].headers["x-request-id"]) == 32
    assert "numes-test-secret" not in json.dumps(result)
    assert "numes-test-secret" not in json.dumps(gateway.status())


def test_numes_stream_uses_first_token_cutoff_while_allowing_active_streams_full_budget(tmp_path, monkeypatch):
    cfg = settings(
        tmp_path,
        groq_api_key="groq-test-secret",
        openrouter_api_key="openrouter-test-secret",
        openrouter_model="example/model:free",
    )
    gateway = Gateway(cfg, Repository(tmp_path))
    recorded = {}

    def respond(provider, instructions, prompt, schema, max_tokens, timeout_seconds):
        recorded[provider.name] = (
            timeout_seconds,
            dict(getattr(gateway._stream_budget, "current", None) or {}),
        )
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

    monkeypatch.setattr(gateway, "request", respond)
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"]["provider"] == "numes"
    assert recorded["numes"][0] == 45
    assert recorded["numes"][1]["first_token_timeout_seconds"] == 14
    assert recorded["numes"][1]["idle_timeout_seconds"] == 20

    sole_cfg = settings(tmp_path, numes_fallback_models="", numes_discover_free_models=False)
    sole_gateway = Gateway(sole_cfg, Repository(tmp_path))
    sole_recorded = {}

    def sole_respond(provider, instructions, prompt, schema, max_tokens, timeout_seconds):
        sole_recorded[provider.name] = (
            timeout_seconds,
            dict(getattr(sole_gateway._stream_budget, "current", None) or {}),
        )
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

    monkeypatch.setattr(sole_gateway, "request", sole_respond)
    sole_gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")
    assert sole_recorded["numes"][0] == 45
    assert sole_recorded["numes"][1]["first_token_timeout_seconds"] is None


def test_free_numes_model_does_not_require_global_provider_confirmation(tmp_path):
    cfg = settings(tmp_path, ai_free_tier_confirmed=False)
    gateway = Gateway(cfg, Repository(tmp_path))

    assert gateway.configured
    assert [provider.name for provider in gateway.providers] == ["numes"]
    status = gateway.status()
    assert status["numes_configured"] is True
    assert status["numes_primary"] is True
    assert status["primary_provider"] == "numes"


@pytest.mark.parametrize(
    ("response", "expected_state"),
    [(401, "unavailable"), (429, "cooling_down")],
)
def test_ai_status_distinguishes_auth_failure_from_quota_cooldown(
    tmp_path, response, expected_state
):
    gateway = Gateway(
        settings(tmp_path),
        Repository(tmp_path),
        httpx.MockTransport(lambda request: httpx.Response(response)),
    )
    with pytest.raises(AIUnavailable):
        gateway.complete(GroundedAnswer, "JSON", "question")

    status = gateway.status()
    assert status["state"] == expected_state
    if response == 401:
        assert "quota" not in status["message"].lower()


def test_structured_schema_logs_field_paths_without_response_content(tmp_path, caplog):
    gateway = Gateway(
        settings(tmp_path),
        Repository(tmp_path),
        httpx.MockTransport(
            lambda request: stream_response(
                json.dumps({"questions": [{"question": "Where is DNA stored?"}]})
            )
        ),
    )

    with pytest.raises(AIUnavailable):
        gateway.complete(QuizBatch, "JSON", "quiz prompt")

    assert "stage=schema validation" in caplog.text
    assert "reason=schema_validation" in caplog.text
    assert "questions.options" in caplog.text
    assert "numes-test-secret" not in caplog.text


def test_structured_output_is_repaired_once_before_failing_over(tmp_path):
    requests = []

    def handler(request):
        payload = json.loads(request.content)
        requests.append(payload)
        if request.url.host == "api.numes.ai":
            content = '{"answer":"missing required fields"}' if len(requests) == 1 else json.dumps(valid_answer())
            return stream_response(content)
        return httpx.Response(503)

    gateway = Gateway(settings(tmp_path), Repository(tmp_path), httpx.MockTransport(handler))
    result = gateway.complete(GroundedAnswer, "Return JSON", "question with allowed source-1")

    assert result["_ai"]["provider"] == "numes"
    assert len(requests) == 2
    repair_prompt = requests[1]["messages"][1]["content"]
    assert "Validation summary: schema_validation" in repair_prompt
    assert "allowed IDs already listed" in repair_prompt
    assert "numes-test-secret" not in repair_prompt


def test_failed_source_grounding_repair_fails_over_without_accepting_unknown_ids(tmp_path):
    calls = []

    def handler(request):
        calls.append(request.url.host)
        if request.url.host == "api.groq.com":
            return httpx.Response(
                200,
                json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(valid_answer())}}]},
            )
        return stream_response(json.dumps({**valid_answer(), "source_ids": ["invented"]}))

    gateway = Gateway(
        settings(
            tmp_path,
            groq_api_key="groq-test-secret",
            numes_fallback_models="",
            numes_discover_free_models=False,
        ),
        Repository(tmp_path),
        httpx.MockTransport(handler),
    )

    def validate(value):
        if not set(value["source_ids"]) <= {"source-1"}:
            raise ValueError("Unsupported source reference")

    result = gateway.complete(
        GroundedAnswer,
        "Return grounded JSON",
        "Use only source-1",
        validate=validate,
    )

    assert result["_ai"]["provider"] == "groq"
    assert calls == ["api.numes.ai", "api.numes.ai", "api.groq.com"]
    assert result["source_ids"] == ["source-1"]


def test_auth_failure_skips_same_provider_retry_and_uses_backup(tmp_path):
    calls = []

    def handler(request):
        calls.append(request.url.host)
        if request.url.host == "api.numes.ai":
            return httpx.Response(401)
        return httpx.Response(
            200,
            json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(valid_answer())}}]},
        )

    cfg = settings(tmp_path, groq_api_key="groq-test-secret")
    gateway = Gateway(cfg, Repository(tmp_path), httpx.MockTransport(handler))

    assert gateway.complete(GroundedAnswer, "JSON", "question")["_ai"]["provider"] == "groq"
    assert calls == ["api.numes.ai", "api.groq.com"]


def test_deadline_stops_retries_before_budget_is_exhausted(tmp_path, monkeypatch):
    now = [100.0]
    cfg = settings(tmp_path, ai_request_timeout_seconds=5)
    gateway = Gateway(cfg, Repository(tmp_path), clock=lambda: now[0])
    calls = []

    def slow_failure(provider, *args, **kwargs):
        calls.append(provider.name)
        now[0] += 4.8
        return httpx.Response(503, headers={"Retry-After": "60"})

    monkeypatch.setattr(gateway, "request", slow_failure)
    monkeypatch.setattr("backend.providers.gateway.time.sleep", lambda _: None)

    with pytest.raises(AIUnavailable):
        gateway.complete(GroundedAnswer, "JSON", "question")

    assert calls == ["numes"]


@pytest.mark.parametrize("failure", ["408", "429", "500", "502", "503", "504", "timeout", "invalid_json"])
def test_numes_provider_failures_fall_back_to_groq(tmp_path, failure, caplog):
    calls = []

    def handler(request):
        calls.append(request.url.host)
        if request.url.host == "api.numes.ai":
            if failure == "timeout":
                raise httpx.ReadTimeout("upstream timeout", request=request)
            if failure == "invalid_json":
                return stream_response("not-json")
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

    cfg = settings(
        tmp_path,
        groq_api_key="groq-test-secret",
        numes_fallback_models="",
        numes_discover_free_models=False,
    )
    gateway = Gateway(cfg, Repository(tmp_path), httpx.MockTransport(handler))
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"]["provider"] == "groq"
    assert calls == ["api.numes.ai", "api.numes.ai", "api.groq.com"]
    assert "numes-test-secret" not in json.dumps(gateway.status())
    assert "AI provider numes" in caplog.text
    if failure in {"408", "429", "500", "502", "503", "504"}:
        assert f"HTTP {failure}" in caplog.text
    assert "numes-test-secret" not in caplog.text


def test_failover_continues_after_first_backup_fails(tmp_path):
    calls = []

    def handler(request):
        calls.append(request.url.host)
        if request.url.host == "openrouter.ai":
            return httpx.Response(
                200,
                json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(valid_answer())}}]},
            )
        return httpx.Response(503, headers={"Retry-After": "1"})

    cfg = settings(
        tmp_path,
        groq_api_key="groq-test-secret",
        openrouter_api_key="openrouter-test-secret",
        openrouter_model="example/model:free",
        numes_fallback_models="",
        numes_discover_free_models=False,
    )
    gateway = Gateway(cfg, Repository(tmp_path), httpx.MockTransport(handler))

    result = gateway.complete(GroundedAnswer, "JSON", "question")

    assert result["_ai"]["provider"] == "openrouter"
    assert calls == [
        "api.numes.ai", "api.numes.ai", "api.groq.com", "api.groq.com",
        "openrouter.ai",
    ]


def test_all_configured_providers_are_tried_even_above_attempt_setting(tmp_path):
    extras = [
        {
            "name": f"backup-{index}",
            "base_url": f"https://backup-{index}.test/v1",
            "api_key": f"backup-test-key-{index}",
            "model": "test-model",
            "timeout_seconds": 5,
        }
        for index in range(6)
    ]
    calls = []

    def handler(request):
        calls.append(request.url.host)
        if request.url.host == "backup-5.test":
            return httpx.Response(
                200,
                json={"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(valid_answer())}}]},
            )
        return httpx.Response(503, headers={"Retry-After": "1"})

    cfg = settings(
        tmp_path,
        ai_max_failover_attempts=1,
        extra_ai_providers_json=json.dumps(extras),
        numes_fallback_models="",
        numes_discover_free_models=False,
    )
    gateway = Gateway(cfg, Repository(tmp_path), httpx.MockTransport(handler))

    result = gateway.complete(GroundedAnswer, "JSON", "question")

    assert result["_ai"]["provider"] == "backup-5"
    assert calls == [
        "api.numes.ai",
        "api.numes.ai",
        *(host for index in range(5) for host in [f"backup-{index}.test"] * 2),
        "backup-5.test",
    ]


def test_all_providers_fail_before_capacity_wait_is_returned(tmp_path):
    calls = []

    def handler(request):
        calls.append(request.url.host)
        return httpx.Response(429, headers={"Retry-After": "3600"})

    cfg = settings(
        tmp_path,
        groq_api_key="groq-test-secret",
        openrouter_api_key="openrouter-test-secret",
        openrouter_model="example/model:free",
        numes_fallback_models="",
        numes_discover_free_models=False,
    )
    gateway = Gateway(cfg, Repository(tmp_path), httpx.MockTransport(handler))

    with pytest.raises(AIUnavailable) as caught:
        gateway.complete(GroundedAnswer, "JSON", "question")

    assert caught.value.retry_after == 60
    assert calls == [
        "api.numes.ai", "api.numes.ai", "api.groq.com", "api.groq.com",
        "openrouter.ai", "openrouter.ai",
    ]


def test_existing_provider_cooldown_is_clamped_to_one_minute(tmp_path):
    cfg = settings(tmp_path)
    gateway = Gateway(cfg, Repository(tmp_path), clock=lambda: 1000)
    numes = next(provider for provider in gateway.providers if provider.name == "numes")
    gateway.cooldown(numes, 3600, reason="upstream")

    assert gateway.reserve(numes) is False
    assert gateway.state(numes)["retry_at"] == 1060


def test_misconfigured_backup_does_not_disable_healthy_numes(tmp_path):
    gateway = Gateway(
        settings(
            tmp_path,
            groq_api_key="groq-test-secret",
            groq_model="unsupported-model",
        ),
        Repository(tmp_path),
    )

    assert gateway.configured
    assert [provider.name for provider in gateway.providers] == ["numes"]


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


@pytest.mark.parametrize(
    ("schema", "payload", "expected"),
    [
        (
            QuizBatch,
            {"analysis": "ignored", "items": [{"question": "Where is DNA stored?", "choices": ["Nucleus", "Ribosome", "Membrane", "Cytoplasm"], "correct_answer": "A", "explanation": "The nucleus stores genetic information.", "source_id": "source-1", "concept": "Nucleus", "extra": "ignored"}]},
            {"questions": [{"question": "Where is DNA stored?", "options": ["Nucleus", "Ribosome", "Membrane", "Cytoplasm"], "correct": 0, "explanation": "The nucleus stores genetic information.", "source_ids": ["source-1"], "concept": "Nucleus"}]},
        ),
        (
            CardBatch,
            {"flashcards": [{"question": "What do ribosomes do?", "answer": "They assemble proteins.", "concept": "Ribosomes", "source_id": "source-1", "extra": True}]},
            {"cards": [{"question": "What do ribosomes do?", "answer": "They assemble proteins.", "concept": "Ribosomes", "source_ids": ["source-1"]}]},
        ),
        (
            ConceptMap,
            {"concepts": [{"id": "nucleus", "label": "Nucleus", "source_ids": ["source-1"]}], "relationships": [], "reasoning": "ignored"},
            {"nodes": [{"id": "nucleus", "label": "Nucleus", "source_ids": ["source-1"]}], "edges": []},
        ),
        (
            ReviewerBatch,
            {"title": "Cells", "summary": "Cells contain structures.", "sections": [{"heading": "Nucleus", "content": "Stores genetic information."}], "practiceQuestions": [], "warnings": [], "extra": "ignored"},
            {"title": "Cells", "overview": "Cells contain structures.", "sections": [{"heading": "Nucleus", "content": "Stores genetic information."}], "practice_questions": [], "warnings": []},
        ),
    ],
)
def test_deepseek_style_structured_outputs_normalize_without_weakening_required_fields(
    schema, payload, expected
):
    wrapped = '<think>brief internal reasoning</think>\n```json\n' + json.dumps(payload) + '\n```'
    normalized = normalize_structured_output(schema, parse_json_object(wrapped))

    assert normalized == expected
    assert schema.model_validate(normalized)


def test_quiz_normalization_does_not_allow_unknown_source_ids(tmp_path, caplog):
    payload = {
        "questions": [{
            "question": "Where is DNA stored?",
            "options": ["Nucleus", "Ribosome", "Membrane", "Cytoplasm"],
            "correct": "Nucleus",
            "explanation": "The nucleus stores genetic information.",
            "source_id": "invented-source",
            "concept": "Nucleus",
        }]
    }
    ai = AIService(
        settings(tmp_path),
        Repository(tmp_path),
        httpx.MockTransport(lambda request: stream_response(
            '<think>reasoning</think>\n```json\n' + json.dumps(payload) + '\n```'
        )),
    )

    with pytest.raises(AIUnavailable, match="source or format checks"):
        ai.generate(
            {"kind": "quiz", "topic": "cells", "count": 1, "difficulty": "easy", "pages": None},
            [{"id": "source-1", "name": "Cells", "text": "The nucleus stores genetic information."}],
        )
    assert "stage=source validation reason=unsupported_source_reference" in caplog.text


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


@pytest.mark.parametrize("failure_mode", ["429_overloaded", "500", "502", "503", "504", "408", "timeout"])
def test_numes_failures_fall_back_to_amazon_ergo_free_before_external_backups(tmp_path, failure_mode):
    attempted_models = []
    request_ids = []

    def handler(request):
        request_ids.append(request.headers.get("x-request-id"))
        if request.url.host == "api.groq.com":
            pytest.fail("External backup provider should not run when amazon/ergo-1.0:free succeeds")
        payload = json.loads(request.content)
        attempted_models.append(payload["model"])
        if payload["model"] == "deepseek/deepseek-v4.1-flash:free":
            assert payload["reasoning"] == {"effort": "none", "exclude": True}
            if failure_mode == "timeout":
                raise httpx.ReadTimeout("upstream stall", request=request)
            if failure_mode == "429_overloaded":
                return httpx.Response(
                    429,
                    json={
                        "error": {
                            "code": 429,
                            "message": "provider capacity is exhausted",
                            "metadata": {"error_type": "provider_overloaded"},
                        }
                    },
                )
            return httpx.Response(int(failure_mode), headers={"Retry-After": "1"})
        assert payload["model"] == "amazon/ergo-1.0:free"
        assert "reasoning" not in payload
        assert payload["response_format"] == {"type": "json_object"}
        return stream_response(json.dumps(valid_answer()))

    gateway = Gateway(
        settings(tmp_path, groq_api_key="groq-test-secret"),
        Repository(tmp_path),
        httpx.MockTransport(handler),
        clock=lambda: 1000.0,
    )
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"] == {"provider": "numes", "model": "amazon/ergo-1.0:free"}
    assert "amazon/ergo-1.0:free" in attempted_models
    if failure_mode == "429_overloaded":
        # Capacity exhaustion immediately skips redundant retry on the same overloaded model.
        assert attempted_models == ["deepseek/deepseek-v4.1-flash:free", "amazon/ergo-1.0:free"]
    else:
        assert attempted_models == [
            "deepseek/deepseek-v4.1-flash:free",
            "deepseek/deepseek-v4.1-flash:free",
            "amazon/ergo-1.0:free",
        ]
    assert len(set(request_ids)) == len(request_ids)
    assert gateway.status()["state"] == "ready"

    # Follow-up request inside per-model cooldown routes directly to healthy Ergo without wasting a call.
    attempted_models.clear()
    second = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables again.")
    assert second["_ai"] == {"provider": "numes", "model": "amazon/ergo-1.0:free"}
    assert attempted_models == ["amazon/ergo-1.0:free"]


def test_numes_dynamically_discovers_sorted_free_models_and_skips_paid_or_nontext(tmp_path):
    attempted_models = []
    catalog_requests = []

    def handler(request):
        if request.url.path.endswith("/models"):
            catalog_requests.append((dict(request.url.params), request.headers.get("authorization")))
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": "openai/gpt-5",
                            "architecture": {"output_modalities": ["text"]},
                            "supported_parameters": ["response_format", "structured_outputs"],
                        },
                        {
                            "id": "vision/image-only:free",
                            "architecture": {"output_modalities": ["image"]},
                            "supported_parameters": [],
                        },
                        {
                            "id": "qwen/qwen-3-free:free",
                            "architecture": {"output_modalities": ["text"]},
                            "supported_parameters": ["response_format", "structured_outputs"],
                        },
                    ]
                },
            )
        payload = json.loads(request.content)
        attempted_models.append(payload["model"])
        if payload["model"] in {"deepseek/deepseek-v4.1-flash:free", "amazon/ergo-1.0:free"}:
            return httpx.Response(503, headers={"Retry-After": "1"})
        assert payload["model"] == "qwen/qwen-3-free:free"
        assert payload["response_format"]["type"] == "json_schema"
        return stream_response(json.dumps(valid_answer()))

    gateway = Gateway(
        settings(tmp_path),
        Repository(tmp_path),
        httpx.MockTransport(handler),
        clock=lambda: 2000.0,
    )
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"] == {"provider": "numes", "model": "qwen/qwen-3-free:free"}
    assert "openai/gpt-5" not in attempted_models
    assert "vision/image-only:free" not in attempted_models
    assert attempted_models[-1] == "qwen/qwen-3-free:free"
    assert catalog_requests == [
        (
            {"output_modalities": "text", "sort": "pricing-low-to-high"},
            "Bearer numes-test-secret",
        )
    ]


@pytest.mark.parametrize("envelope_mode", ["sse_inband", "http200_keepalive"])
def test_numes_error_envelopes_inside_http_200_trigger_fallback(tmp_path, envelope_mode):
    attempted = []

    def handler(request):
        payload = json.loads(request.content)
        attempted.append(payload["model"])
        if payload["model"] == "deepseek/deepseek-v4.1-flash:free":
            if envelope_mode == "sse_inband":
                body = (
                    'data: {"error":{"code":502,"message":"upstream rejected","metadata":{"error_type":"provider_unavailable"}}}\n\n'
                    "data: [DONE]\n\n"
                ).encode()
                return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)
            return httpx.Response(
                200,
                json={"error": {"code": 429, "message": "busy", "metadata": {"error_type": "provider_overloaded"}}},
            )
        return stream_response(json.dumps(valid_answer()))

    gateway = Gateway(
        settings(tmp_path),
        Repository(tmp_path),
        httpx.MockTransport(handler),
        clock=lambda: 3000.0,
    )
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"] == {"provider": "numes", "model": "amazon/ergo-1.0:free"}
    assert attempted[-1] == "amazon/ergo-1.0:free"


def test_numes_sse_stream_enforces_wall_clock_deadline_on_keepalives():
    provider = Provider(
        "numes",
        "deepseek/deepseek-v4.1-flash:free",
        "numes-test-secret",
        100,
        "https://api.numes.ai/api/v1",
        timeout_seconds=10,
    )
    clock_now = [0.0]

    def fake_monotonic():
        clock_now[0] += 6.0
        return clock_now[0]

    def keepalive_handler(request):
        body = b": keepalive\n\n: keepalive\n\ndata: {\"choices\":[{\"delta\":{\"content\":\"{}\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)

    client = OpenAICompatibleClient(
        provider,
        httpx.MockTransport(keepalive_handler),
        monotonic=fake_monotonic,
    )
    with pytest.raises(httpx.ReadTimeout, match="wall-clock deadline"):
        client.complete([{"role": "user", "content": "hi"}], timeout_seconds=10, stream=True)


def test_numes_400_response_format_rejection_downgrades_gracefully(tmp_path):
    seen_formats = []

    def handler(request):
        payload = json.loads(request.content)
        if payload["model"] == "deepseek/deepseek-v4.1-flash:free":
            return httpx.Response(
                429,
                json={"error": {"code": 429, "message": "busy", "metadata": {"error_type": "provider_overloaded"}}},
            )
        seen_formats.append(payload.get("response_format"))
        if payload.get("response_format") is not None:
            return httpx.Response(400, json={"error": {"code": 400, "message": "response_format unsupported"}})
        return stream_response(json.dumps(valid_answer()))

    gateway = Gateway(
        settings(tmp_path),
        Repository(tmp_path),
        httpx.MockTransport(handler),
        clock=lambda: 4000.0,
    )
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"] == {"provider": "numes", "model": "amazon/ergo-1.0:free"}
    assert seen_formats == [{"type": "json_object"}, None]


def test_refined_system_prompt_includes_cdmento_identity_and_capabilities():
    assert PROMPT_REVISION >= 6
    assert "CdMento" in SYSTEM
    for phrase in ("flashcards", "quizzes", "mind maps", "MentoSearch", "Output valid JSON only"):
        assert phrase in SYSTEM


def test_admin_system_stats_reports_active_numes_provider_and_model(tmp_path):
    cfg = settings(tmp_path, auth_mode="local", admin_emails="admin@example.com")
    app = create_app(config=cfg)
    app.state.services.repo.put("local-workspace", "profile", {"id": "account", "role": "admin"})
    client = TestClient(app)
    resp = client.get("/api/v1/admin/system_stats")
    assert resp.status_code == 200
    data = resp.json()
    assert data["ai_provider"] == "Numes AI"
    assert data["ai_model"] == "deepseek/deepseek-v4.1-flash:free"


def test_numes_silent_keepalive_aborts_early_at_first_token_deadline():
    provider = Provider(
        "numes",
        "amazon/ergo-1.0:free",
        "numes-test-secret",
        100,
        "https://api.numes.ai/api/v1",
        timeout_seconds=45,
    )
    ticks = iter([0.0, 5.0, 11.0, 12.5])

    def keepalive_handler(request):
        body = b": keepalive\n\n: keepalive\n\n: keepalive\n\ndata: [DONE]\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)

    client = OpenAICompatibleClient(
        provider,
        httpx.MockTransport(keepalive_handler),
        monotonic=lambda: next(ticks),
    )
    with pytest.raises(httpx.ReadTimeout, match="first-token deadline"):
        client.complete(
            [{"role": "user", "content": "hi"}],
            timeout_seconds=45,
            stream=True,
            first_token_timeout_seconds=12,
        )


def test_numes_active_stream_completes_past_first_token_timeout_without_cancelling():
    provider = Provider(
        "numes",
        "deepseek/deepseek-v4.1-flash:free",
        "numes-test-secret",
        100,
        "https://api.numes.ai/api/v1",
        timeout_seconds=45,
    )
    # Chunk #1 arrives at 4s (< 12s first-token timeout), chunk #2 at 19s (> 12s, < 45s budget, < 12s idle).
    ticks = iter([0.0, 4.0, 4.1, 4.2, 8.0, 13.0, 13.1, 13.2, 18.0, 22.0, 22.1, 22.2])

    def slow_active_handler(request):
        events = [
            {"choices": [{"delta": {"content": '{"ok":'}, "finish_reason": None}]},
            {"choices": [{"delta": {"content": " true"}, "finish_reason": None}]},
            {"choices": [{"delta": {"content": "}"}, "finish_reason": "stop"}]},
        ]
        body = "".join(f"data: {json.dumps(e)}\n\n" for e in events) + "data: [DONE]\n\n"
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body.encode())

    client = OpenAICompatibleClient(
        provider,
        httpx.MockTransport(slow_active_handler),
        monotonic=lambda: next(ticks, 22.2),
    )
    resp = client.complete(
        [{"role": "user", "content": "hi"}],
        timeout_seconds=45,
        stream=True,
        first_token_timeout_seconds=12,
        idle_timeout_seconds=12,
    )
    assert resp.status_code == 200
    assert json.loads(resp.json()["choices"][0]["message"]["content"]) == {"ok": True}


def test_search_brief_normalizes_topic_alias_and_long_title():
    payload = {
        "topic": "SHA-256 " + ("Cryptographic Hash Study " * 10),
        "summary": "SHA-256 produces a 256-bit digest.",
        "overview_evidence_ids": ["ev-1"],
        "sections": [
            {
                "title": "Design",
                "bullets": [
                    {
                        "text": "The studies analyze pipelined SHA-256 hardware cores for embedded applications.",
                        "evidence_ids": ["ev-1"],
                    }
                ],
            }
        ],
    }
    normalized = normalize_structured_output(SearchBrief, payload)
    validated = SearchBrief.model_validate(normalized)
    assert len(validated.title) <= 160
    assert validated.overview == "SHA-256 produces a 256-bit digest."
    assert validated.sections[0].heading == "Design"


def test_numes_continuous_smart_retry_recovers_after_repeated_429_and_503(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.providers.gateway.time.sleep", lambda _: None)
    seen = []

    def handler(request):
        if request.url.host == "api.cloudflare.com":
            pytest.fail("Cloudflare backup should not run while Numes recovers inside continuous retry loop")
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "deepseek/deepseek-v4.1-flash:free"}, {"id": "amazon/ergo-1.0:free"}]})
        payload = json.loads(request.content)
        seen.append(payload["model"])
        if len(seen) < 4:
            return httpx.Response(
                429 if len(seen) % 2 else 503,
                json={"error": {"code": 429, "message": "busy", "metadata": {"error_type": "provider_overloaded"}}},
            )
        return stream_response(json.dumps(valid_answer()))

    gateway = Gateway(
        settings(
            tmp_path,
            cloudflare_api_token="cf-token",
            cloudflare_account_id="a" * 32,
            cloudflare_free_tier_confirmed=True,
        ),
        Repository(tmp_path),
        httpx.MockTransport(handler),
        clock=lambda: 5000.0,
    )
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"]["provider"] == "numes"
    assert len(seen) == 4


def test_numes_short_cooldown_allows_immediate_subsequent_retry(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.providers.gateway.time.sleep", lambda _: None)
    now = [6000.0]
    mode = ["fail"]

    def handler(request):
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": []})
        if mode[0] == "fail":
            return httpx.Response(
                429,
                json={"error": {"code": 429, "message": "busy", "metadata": {"error_type": "provider_overloaded"}}},
            )
        return stream_response(json.dumps(valid_answer()))

    gateway = Gateway(
        settings(tmp_path, numes_max_attempts=2),
        Repository(tmp_path),
        httpx.MockTransport(handler),
        clock=lambda: now[0],
    )
    with pytest.raises(AIUnavailable) as caught:
        gateway.complete(GroundedAnswer, "Return JSON", "First question")

    assert caught.value.retry_after == 3
    assert gateway.status()["state"] == "cooling_down"

    now[0] += 3.5
    mode[0] = "ok"
    second = gateway.complete(GroundedAnswer, "Return JSON", "Hello who are you")
    assert second["_ai"]["provider"] == "numes"


def test_numes_truncation_finish_reason_length_bumps_max_tokens_and_succeeds(tmp_path):
    token_limits = []

    def handler(request):
        payload = json.loads(request.content)
        token_limits.append(payload["max_tokens"])
        if len(token_limits) == 1:
            return httpx.Response(
                200,
                json={"choices": [{"finish_reason": "length", "message": {"content": '{"answer":"partial'}}]},
            )
        return stream_response(json.dumps(valid_answer()))

    gateway = Gateway(settings(tmp_path), Repository(tmp_path), httpx.MockTransport(handler))
    result = gateway.complete(GroundedAnswer, "Return JSON", "Detailed guide", max_tokens=1200)

    assert result["_ai"]["provider"] == "numes"
    assert token_limits == [1200, 2200]


def test_chat_allows_greeting_and_cdmento_identity_without_weakening_study_grounding(tmp_path):
    def handler(request):
        payload = json.loads(request.content)
        prompt = payload["messages"][1]["content"]
        if "Hello who are you" in prompt:
            content = json.dumps({
                "answer": "I am CdMento, your AI study tutor built into the CdMento workspace.",
                "source_ids": [],
                "citations": [],
            })
        else:
            content = json.dumps({
                "answer": "Uncited claim outside sources.",
                "source_ids": [],
                "citations": [],
            })
        return stream_response(content)

    ai = AIService(settings(tmp_path), Repository(tmp_path), httpx.MockTransport(handler))
    sources = [{"id": "s1", "name": "Doc", "text": "Variables store values in memory."}]

    greeting = ai.answer({}, sources, "Hello who are you", [])
    assert "CdMento" in greeting["answer"]

    with pytest.raises(AIUnavailable):
        ai.answer({}, sources, "Explain variables cleanly", [])


def test_numes_skips_stalled_ergo_fallback_in_second_cycle_and_recovers_deepseek(tmp_path, monkeypatch):
    monkeypatch.setattr("backend.providers.gateway.time.sleep", lambda _: None)
    now = [1000.0]
    models_seen = []

    def handler(request):
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": []})
        payload = json.loads(request.content)
        models_seen.append(payload["model"])
        if payload["model"] == "amazon/ergo-1.0:free":
            now[0] += 5.1
            raise httpx.ReadTimeout("ergo silent stall", request=request)
        if models_seen.count("deepseek/deepseek-v4.1-flash:free") < 2:
            now[0] += 0.2
            return httpx.Response(
                429,
                json={"error": {"code": 429, "message": "busy", "metadata": {"error_type": "provider_overloaded"}}},
            )
        return stream_response(json.dumps(valid_answer()))

    gateway = Gateway(
        settings(
            tmp_path,
            cloudflare_api_token="cf-token",
            cloudflare_account_id="a" * 32,
            cloudflare_free_tier_confirmed=True,
        ),
        Repository(tmp_path),
        httpx.MockTransport(handler),
        clock=lambda: now[0],
    )
    result = gateway.complete(GroundedAnswer, "Return JSON", "Explain variables.")

    assert result["_ai"] == {"provider": "numes", "model": "deepseek/deepseek-v4.1-flash:free"}
    assert models_seen == [
        "deepseek/deepseek-v4.1-flash:free",
        "amazon/ergo-1.0:free",
        "deepseek/deepseek-v4.1-flash:free",
    ]


def test_vercel_job_uses_short_lease_and_resets_retries_on_checkpoint(tmp_path, monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    repo = Repository(tmp_path)
    cfg = settings(tmp_path)
    ai = AIService(cfg, repo)
    svc = Services(cfg, repo, object(), ai)

    owner = "u1"
    repo.put(owner, "notebooks", {"id": "nb1", "title": "Nb"})
    repo.put(
        owner,
        "sources",
        {
            "id": "s1",
            "notebook": "nb1",
            "name": "Doc.docx",
            "status": "ready",
            "text": "Word " * 1600,
            "checksum": "c1",
            "chunks": [
                {"section": 1, "text": "Part one. " + "a" * 6200},
                {"section": 2, "text": "Part two. " + "b" * 100},
            ],
        },
    )
    job = svc.enqueue(
        owner,
        "generate",
        notebook="nb1",
        source_ids=["s1"],
        request={"kind": "guide", "style": "detailed", "topic": "", "count": 8, "difficulty": "medium", "pages": None, "source_ids": ["s1"]},
        cache_key="k1",
        artifact_id="art1",
        retry_count=4,
    )

    monkeypatch.setattr(
        ai.gateway,
        "complete",
        lambda *args, **kwargs: {
            "title": "Guide",
            "overview": "Overview",
            "sections": [{"heading": "H1", "content": "C1"}],
            "practice_questions": [],
            "warnings": [],
            "_ai": {"provider": "numes", "model": cfg.numes_model},
        },
    )
    before = __import__("time").time()
    svc.run_job(owner, job["id"])
    updated = repo.get(owner, "jobs", job["id"])
    assert updated["progress"] == 1
    assert updated["total"] == 2
    assert updated["retry_count"] == 0
    assert updated["status"] == "queued"

    # Also verify active lease during processing on Vercel is bounded (~75s), never 600s.
    monkeypatch.setattr(ai.gateway, "complete", lambda *args, **kwargs: (_ for _ in ()).throw(AIUnavailable(retry_after=3)))
    svc.run_job(owner, job["id"])
    waiting = repo.get(owner, "jobs", job["id"])
    assert waiting["status"] == "waiting"
    assert waiting["lease_until"] == 0
    assert waiting["retry_at"] - before < 15


def test_reviewer_section_aliases_normalize_cleanly():
    payload = {
        "title": "Tech Guide",
        "summary": "Brief overview of sections.",
        "topics": [{"title": "Architecture", "text": "Modular design details."}],
        "questions": [{"question": "Why modular?", "answer": "For maintainability."}],
    }
    normalized = normalize_structured_output(ReviewerBatch, payload)
    validated = ReviewerBatch.model_validate(normalized)
    assert validated.sections[0].heading == "Architecture"
    assert validated.sections[0].content == "Modular design details."
    assert validated.practice_questions[0].question == "Why modular?"


def test_broad_topic_chat_query_spreads_selection_across_single_document():
    sources = [
        {
            "id": "doc-1",
            "name": "Chapter_1-to-3.docx",
            "chunks": [
                {"section": i, "text": f"Chapter section {i} discusses module {i}. " + ("detail " * 80)}
                for i in range(1, 21)
            ],
        }
    ]
    units = source_units(sources)
    selected = select_chat_units(units, "what are the topics", sources_count=1)
    selected_sections = [u["section"] for u in selected]

    assert len(selected) == 12
    assert selected_sections[0] == 1
    assert selected_sections[-1] == 20
