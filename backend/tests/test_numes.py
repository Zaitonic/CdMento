import json

import httpx
import pytest

from backend.config import Settings
from backend.ai import AIService
from backend.providers.gateway import AIUnavailable, Gateway, normalize_structured_output, parse_json_object
from backend.repository import Repository
from backend.schemas import CardBatch, ConceptMap, GroundedAnswer, QuizBatch, ReviewerBatch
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


def test_numes_gets_full_attempt_timeout_before_backup_providers(tmp_path, monkeypatch):
    cfg = settings(
        tmp_path,
        groq_api_key="groq-test-secret",
        openrouter_api_key="openrouter-test-secret",
        openrouter_model="example/model:free",
    )
    gateway = Gateway(cfg, Repository(tmp_path))
    timeouts = {}

    def respond(provider, instructions, prompt, schema, max_tokens, timeout_seconds):
        timeouts[provider.name] = timeout_seconds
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
    assert timeouts["numes"] == 45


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
        settings(tmp_path, groq_api_key="groq-test-secret"),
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

    cfg = settings(tmp_path, groq_api_key="groq-test-secret")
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
