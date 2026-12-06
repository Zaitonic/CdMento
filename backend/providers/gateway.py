"""Free-tier provider routing. Secrets and original files never enter public responses."""

import hashlib
import json
import logging
import os
import random
import re
import ssl
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import get_args
from urllib.parse import urlsplit
import uuid
import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

log = logging.getLogger(__name__)


class ExtraProviderConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: str = Field(min_length=1, max_length=64)
    base_url: str
    api_key: str = Field(min_length=1)
    model: str = Field(min_length=1, max_length=200)
    enabled: bool = True
    timeout_seconds: int = Field(default=30, ge=5, le=60)
    extra_headers: dict[str, str] = Field(default_factory=dict)

    @field_validator("name")
    @classmethod
    def valid_name(cls, value):
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]*", value):
            raise ValueError("name must contain only letters, numbers, '.', '_' or '-'")
        return value

    @field_validator("base_url")
    @classmethod
    def valid_url(cls, value):
        normalized = value.rstrip("/")
        parsed = urlsplit(normalized)
        if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
            raise ValueError("base_url must use https://")
        return normalized


def parse_extra_providers(raw, local_mode=False):
    """Parse optional server-only provider JSON; bad entries are skipped safely."""
    if not raw:
        return []
    try:
        values = json.loads(raw) if isinstance(raw, str) else raw
        if not isinstance(values, list):
            raise ValueError("must be a JSON array")
    except (TypeError, ValueError, json.JSONDecodeError) as exc:
        log.warning("Skipping EXTRA_AI_PROVIDERS_JSON: invalid JSON (%s)", exc)
        return []
    result = []
    for index, item in enumerate(values):
        try:
            if local_mode and isinstance(item, dict):
                url = str(item.get("base_url", ""))
                parsed_url = urlsplit(url)
                if parsed_url.scheme == "http" and parsed_url.hostname in {"localhost", "127.0.0.1"}:
                    item = {**item, "base_url": url.rstrip("/").replace("http://", "https://", 1)}
                    # Keep local URLs usable without weakening production validation.
                    parsed = ExtraProviderConfig.model_validate(item)
                    object.__setattr__(parsed, "base_url", url.rstrip("/"))
                else:
                    parsed = ExtraProviderConfig.model_validate(item)
            else:
                parsed = ExtraProviderConfig.model_validate(item)
            if parsed.enabled:
                result.append(parsed)
        except (TypeError, ValueError, ValidationError) as exc:
            log.warning(
                "Skipping extra AI provider at index %s: invalid configuration (%s)",
                index,
                type(exc).__name__,
            )
    return result


class AIUnavailable(ValueError):
    def __init__(
        self,
        message="Free AI providers are temporarily unavailable. Your request can be retried later.",
        retry_after=60,
    ):
        super().__init__(message)
        self.retry_after = max(1, min(int(retry_after), 86400))


class AIRefused(ValueError):
    pass


@dataclass(frozen=True)
class Provider:
    name: str
    model: str
    key: str
    daily_limit: int
    base_url: str = ""
    extra_headers: dict = None
    timeout_seconds: int = 45


def _extract_error_envelope(payload):
    """Return (status_code, error_type, error_dict) if payload holds a top-level error object."""
    if not isinstance(payload, dict):
        return None, None, None
    err = payload.get("error")
    if not isinstance(err, dict):
        return None, None, None
    code = err.get("code")
    meta = err.get("metadata") if isinstance(err.get("metadata"), dict) else {}
    error_type = meta.get("error_type")
    if isinstance(code, int) and 400 <= code <= 599:
        return code, error_type, err
    return None, error_type, err


def _normalize_error_response(response):
    """Convert HTTP 200 keepalive error envelopes into typed HTTP error responses."""
    if response.status_code != 200:
        return response
    try:
        data = response.json()
    except (ValueError, TypeError):
        return response
    code, _, _ = _extract_error_envelope(data)
    if code is not None:
        return httpx.Response(code, headers=dict(response.headers), content=response.content)
    return response


def _strict_json_schema_format(schema):
    """Build OpenAI-compatible strict json_schema response_format from a Pydantic schema."""
    strict_schema = schema.model_json_schema()

    def require_fields(node):
        if isinstance(node, dict):
            if node.get("type") == "object" and "properties" in node:
                node["required"] = list(node["properties"])
                node["additionalProperties"] = False
            for child in node.values():
                require_fields(child)
        elif isinstance(node, list):
            for child in node:
                require_fields(child)

    require_fields(strict_schema)
    return {
        "type": "json_schema",
        "json_schema": {
            "name": schema.__name__,
            "strict": True,
            "schema": strict_schema,
        },
    }


class OpenAICompatibleClient:
    """Small server-side adapter shared by every /chat/completions provider."""

    def __init__(self, provider, transport=None, monotonic=time.monotonic):
        self.provider = provider
        self.transport = transport
        self.monotonic = monotonic

    def complete(
        self,
        messages,
        temperature=0.2,
        max_tokens=2400,
        response_format=None,
        extra_payload=None,
        timeout_seconds=None,
        stream=False,
        first_token_timeout_seconds=None,
        idle_timeout_seconds=None,
    ):
        payload = {
            "model": self.provider.model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if response_format is not None:
            payload["response_format"] = response_format
        if extra_payload:
            payload.update(extra_payload)
        if stream:
            payload["stream"] = True
        headers = {
            **(self.provider.extra_headers or {}),
            "Authorization": f"Bearer {self.provider.key}",
            "X-Request-Id": uuid.uuid4().hex,
        }
        effective_timeout = max(1.0, float(timeout_seconds or self.provider.timeout_seconds))
        started_at = self.monotonic()
        deadline = started_at + effective_timeout
        first_token_deadline = (
            started_at + min(effective_timeout, max(1.0, float(first_token_timeout_seconds)))
            if first_token_timeout_seconds
            else deadline
        )
        idle_limit = max(1.0, float(idle_timeout_seconds)) if idle_timeout_seconds else None
        last_activity = started_at
        if stream and first_token_timeout_seconds:
            read_timeout = max(1.0, min(effective_timeout, float(first_token_timeout_seconds) + 2.0, 20.0))
        else:
            read_timeout = max(1.0, min(effective_timeout, 20.0 if stream else 45.0))
        with httpx.Client(
            transport=self.transport,
            timeout=httpx.Timeout(
                effective_timeout,
                connect=min(5.0, effective_timeout),
                read=read_timeout,
            ),
            verify=ssl.create_default_context(),
            follow_redirects=False,
        ) as client:
            if stream:
                with client.stream(
                    "POST",
                    f"{self.provider.base_url}/chat/completions",
                    headers=headers,
                    json=payload,
                ) as response:
                    response_headers = dict(response.headers)
                    if response.status_code != 200:
                        return httpx.Response(
                            response.status_code,
                            headers=response_headers,
                            content=response.read(),
                        )
                    content_type = response.headers.get("content-type", "")
                    if "text/event-stream" not in content_type:
                        return _normalize_error_response(
                            httpx.Response(
                                response.status_code,
                                headers=response_headers,
                                content=response.read(),
                            )
                        )
                    content = []
                    finish_reason = "stop"
                    try:
                        for line in response.iter_lines():
                            # Enforce total deadline plus faster first-token/idle cutoffs so silent keepalives abort quickly without killing active streams.
                            now = self.monotonic()
                            if now >= deadline:
                                raise httpx.ReadTimeout(
                                    "Provider stream exceeded wall-clock deadline",
                                    request=response.request,
                                )
                            if not content and now >= first_token_deadline:
                                raise httpx.ReadTimeout(
                                    "Provider stream exceeded first-token deadline",
                                    request=response.request,
                                )
                            if content and idle_limit is not None and (now - last_activity) >= idle_limit:
                                raise httpx.ReadTimeout(
                                    "Provider stream stalled between chunks",
                                    request=response.request,
                                )
                            if not line.startswith("data:"):
                                continue
                            event = line[5:].strip()
                            if event == "[DONE]":
                                break
                            chunk = json.loads(event)
                            if chunk.get("error"):
                                code, _, err_dict = _extract_error_envelope(chunk)
                                if code is not None and not content:
                                    return httpx.Response(
                                        code,
                                        headers=response_headers,
                                        json={"error": err_dict},
                                    )
                                raise httpx.DecodingError(
                                    "Provider stream returned an error",
                                    request=response.request,
                                )
                            choices = chunk.get("choices") or []
                            if not choices:
                                continue
                            choice = choices[0]
                            delta = choice.get("delta", {}).get("content", "")
                            if delta:
                                content.append(delta)
                                last_activity = self.monotonic()
                            if choice.get("finish_reason"):
                                finish_reason = choice["finish_reason"]
                            end_now = self.monotonic()
                            if end_now >= deadline:
                                raise httpx.ReadTimeout(
                                    "Provider stream exceeded wall-clock deadline",
                                    request=response.request,
                                )
                            if not content and end_now >= first_token_deadline:
                                raise httpx.ReadTimeout(
                                    "Provider stream exceeded first-token deadline",
                                    request=response.request,
                                )
                    except (json.JSONDecodeError, IndexError, TypeError) as exc:
                        raise httpx.DecodingError("Invalid OpenAI-compatible stream", request=response.request) from exc
                    return httpx.Response(
                        200,
                        headers=response_headers,
                        json={"choices": [{"finish_reason": finish_reason, "message": {"content": "".join(content)}}]},
                    )
            return _normalize_error_response(
                client.post(
                    f"{self.provider.base_url}/chat/completions",
                    headers=headers,
                    json=payload,
                )
            )


def parse_json_object(content):
    """Parse strict JSON responses, tolerating common model wrappers safely."""
    if not isinstance(content, str):
        raise ValueError("The model response was not text.")
    cleaned = re.sub(
        r"<(?:think|analysis)\b[^>]*>.*?</(?:think|analysis)\s*>",
        "",
        content,
        flags=re.IGNORECASE | re.DOTALL,
    ).strip()
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned, flags=re.IGNORECASE).strip()
    start = cleaned.find("{")
    if start < 0:
        raise ValueError("The model response did not contain a JSON object.")
    value, _ = json.JSONDecoder().raw_decode(cleaned[start:])
    if not isinstance(value, dict):
        raise ValueError("The model response was not a JSON object.")
    return value


def normalize_structured_output(model, value):
    """Keep schema fields, map narrow provider aliases, and leave validation strict."""
    if isinstance(value, list):
        args = get_args(model)
        return [normalize_structured_output(args[0], item) for item in value] if args else value
    if not isinstance(value, dict):
        return value

    fields = getattr(model, "model_fields", None)
    if not fields:
        return value

    aliases = {
        "source_ids": ("source_id",),
        **{
            "CardBatch": {"cards": ("flashcards", "items")},
            "QuizBatch": {"questions": ("items",)},
            "QuizQuestion": {
                "options": ("choices",),
                "correct": ("correct_answer",),
            },
            "ConceptMap": {"nodes": ("concepts",), "edges": ("relationships",)},
            "ReviewerBatch": {
                "overview": ("summary",),
                "sections": ("topics", "modules"),
                "practice_questions": ("practiceQuestions", "questions"),
            },
            "ReviewerSection": {
                "heading": ("title", "name", "section"),
                "content": ("text", "body", "summary"),
            },
            "SearchBrief": {
                "title": ("topic", "subject", "heading", "name", "query"),
                "overview": ("summary", "introduction"),
            },
            "BriefSection": {
                "heading": ("title", "name", "section"),
                "points": ("items", "bullets"),
            },
        }.get(model.__name__, {}),
    }
    normalized = {}
    for name, field in fields.items():
        key = next(
            (
                candidate
                for candidate in (name, *aliases.get(name, ()))
                if candidate in value
            ),
            None,
        )
        if key is None:
            continue
        field_value = value[key]
        if model.__name__ == "SearchBrief" and name == "title" and isinstance(field_value, str):
            trimmed = " ".join(field_value.split())
            if len(trimmed) > 160:
                trimmed = trimmed[:157].rstrip() + "..."
            field_value = trimmed
        elif model.__name__ == "ReviewerBatch" and name == "title" and isinstance(field_value, str):
            trimmed = " ".join(field_value.split())
            if len(trimmed) > 200:
                trimmed = trimmed[:197].rstrip() + "..."
            field_value = trimmed
        elif model.__name__ == "ReviewerBatch" and name == "sections" and isinstance(field_value, list):
            field_value = field_value[:8]
        elif model.__name__ == "ReviewerBatch" and name == "practice_questions" and isinstance(field_value, list):
            field_value = field_value[:8]
        if name == "source_ids" and isinstance(field_value, str):
            field_value = [field_value]
        elif model.__name__ == "QuizQuestion" and name == "correct" and isinstance(field_value, str):
            options = value.get("options", value.get("choices", []))
            answer = field_value.strip()
            if isinstance(options, list):
                matches = [
                    index
                    for index, option in enumerate(options)
                    if isinstance(option, str) and option.strip() == answer
                ]
                if len(matches) == 1:
                    field_value = matches[0]
                elif answer.upper() in {"A", "B", "C", "D"}:
                    field_value = ord(answer.upper()) - ord("A")
        normalized[name] = normalize_structured_output(field.annotation, field_value)
    return normalized


class Gateway:
    OWNER = "__ai_gateway__"

    def __init__(self, settings, repo, transport=None, clock=time.time):
        self.settings, self.repo, self.transport, self.clock = (
            settings,
            repo,
            transport,
            clock,
        )
        self.lock = threading.RLock()
        self.providers = []
        self.model_checks = {}
        self._numes_models_cache = {}
        self._response_format_overrides = {}
        self._stream_budget = threading.local()
        self.problem = ""
        self.freellmapi_diagnostic = {
            "status": "disabled",
            "model": settings.freellmapi_model,
            "message": "FreeLLMAPI is disabled.",
            "last_latency_ms": None,
        }
        vercel = os.getenv("VERCEL") == "1" or bool(os.getenv("VERCEL_ENV"))
        freellmapi_url = settings.freellmapi_base_url.strip().rstrip("/")
        parsed_freellmapi_url = urlsplit(freellmapi_url)
        local_router = parsed_freellmapi_url.hostname in {"localhost", "127.0.0.1"}
        if settings.freellmapi_enabled:
            diagnostic_error = None
            if vercel and local_router:
                diagnostic_error = "Localhost URL cannot be reached from Vercel; configure a public HTTPS proxy URL"
            elif not settings.freellmapi_api_key:
                diagnostic_error = "FREELLMAPI_API_KEY is missing"
            elif not settings.freellmapi_model.strip():
                diagnostic_error = "FREELLMAPI_MODEL is empty"
            elif not settings.freellmapi_free_tier_confirmed:
                diagnostic_error = "FREELLMAPI_FREE_TIER_CONFIRMED must be true"
            elif not parsed_freellmapi_url.hostname or parsed_freellmapi_url.username or parsed_freellmapi_url.password or parsed_freellmapi_url.query or parsed_freellmapi_url.fragment:
                diagnostic_error = "FREELLMAPI_BASE_URL is invalid"
            elif parsed_freellmapi_url.scheme != "https" and not (
                not vercel and settings.data_backend == "sqlite"
                and parsed_freellmapi_url.scheme == "http" and local_router
            ):
                diagnostic_error = "FREELLMAPI_BASE_URL must use HTTPS outside local development"
            if diagnostic_error:
                self.freellmapi_diagnostic.update(status="misconfigured", message=diagnostic_error)
                log.warning("FreeLLMAPI misconfigured: %s", diagnostic_error)
            else:
                self.freellmapi_diagnostic.update(status="active", message="Configured; connectivity is checked on AI requests.")
        if not settings.ai_enabled:
            self.freellmapi_diagnostic.update(status="disabled", message="AI is disabled on this server.")
            self.problem = "AI is disabled on this server."
            return
        if not any(
            (
                settings.numes_api_key,
                settings.groq_api_key,
                settings.openrouter_api_key,
                settings.cloudflare_api_token,
                settings.freellmapi_api_key,
                settings.gemini_api_key,
                settings.cerebras_api_key,
                settings.nvidia_api_key,
                settings.extra_ai_providers_json,
            )
        ):
            self.problem = "Add a Groq, OpenRouter, or Cloudflare key to the server .env file to enable AI."
            return
        numes_free_ready = bool(settings.numes_api_key) and settings.numes_model.strip().endswith(":free")
        if not settings.ai_free_tier_confirmed and not numes_free_ready:
            if self.freellmapi_diagnostic["status"] == "active":
                self.freellmapi_diagnostic.update(status="misconfigured", message="AI_FREE_TIER_CONFIRMED must be true")
            self.problem = "Confirm unbilled/free-plan provider accounts in the server configuration first."
            return
        if not settings.ai_free_tier_confirmed and self.freellmapi_diagnostic["status"] == "active":
            self.freellmapi_diagnostic.update(status="misconfigured", message="AI_FREE_TIER_CONFIRMED must be true")
        if settings.ai_free_tier_confirmed and self.freellmapi_diagnostic["status"] == "active":
            self.providers.append(
                Provider(
                    "freellmapi",
                    settings.freellmapi_model,
                    settings.freellmapi_api_key,
                    settings.ai_daily_requests,
                    freellmapi_url,
                    {},
                    min(30, settings.ai_request_timeout_seconds),
                )
            )
        if settings.numes_api_key:
            numes_url = settings.numes_base_url.strip().rstrip("/")
            parsed_numes_url = urlsplit(numes_url)
            if (
                parsed_numes_url.scheme != "https"
                or parsed_numes_url.hostname != "api.numes.ai"
                or parsed_numes_url.username
                or parsed_numes_url.password
                or parsed_numes_url.query
                or parsed_numes_url.fragment
            ):
                log.warning("Skipping Numes provider: invalid HTTPS base URL")
            elif not settings.numes_model.strip().endswith(":free"):
                log.warning("Skipping Numes provider: configured model is not marked free")
            else:
                self.providers.append(
                    Provider(
                        "numes",
                        settings.numes_model.strip(),
                        settings.numes_api_key,
                        settings.ai_daily_requests,
                        numes_url,
                        {},
                        min(45, settings.ai_request_timeout_seconds),
                    )
                )
        if not settings.ai_free_tier_confirmed:
            if not self.providers:
                self.problem = "Numes needs a valid key, HTTPS URL, and :free model, or confirm free-tier providers in server settings."
            return
        if settings.groq_api_key:
            if settings.groq_model not in {"openai/gpt-oss-120b", "openai/gpt-oss-20b"}:
                self.problem = "Groq model is outside the approved free-plan allowlist."
                log.warning("Skipping Groq provider: model is outside the approved free-plan allowlist")
            else:
                self.providers.append(
                    Provider(
                        "groq",
                        settings.groq_model,
                        settings.groq_api_key,
                        settings.ai_daily_requests,
                        "https://api.groq.com/openai/v1",
                        {},
                        settings.ai_request_timeout_seconds,
                    )
                )
        if settings.openrouter_api_key:
            model = settings.openrouter_model
            if (
                not model.endswith(":free")
                or model.count(":") != 1
                or ":online" in model
            ):
                self.problem = "OpenRouter requires an explicit :free model. Paid fallback models are not allowed."
                log.warning("Skipping OpenRouter provider: an explicit :free model is required")
            else:
                self.providers.append(
                    Provider(
                        "openrouter",
                        model,
                        settings.openrouter_api_key,
                        min(40, settings.ai_daily_requests),
                        "https://openrouter.ai/api/v1",
                        {},
                        settings.ai_request_timeout_seconds,
                    )
                )
        if (
            settings.cloudflare_api_token
            and not settings.cloudflare_free_tier_confirmed
            and not self.providers
        ):
            self.problem = "Confirm Cloudflare Workers Free (no paid plan or prepaid AI Gateway billing) before enabling Cloudflare."
            return
        if settings.cloudflare_api_token and settings.cloudflare_free_tier_confirmed:
            if not re.fullmatch(r"[a-fA-F0-9]{32}", settings.cloudflare_account_id):
                self.problem = "Cloudflare requires a valid 32-character account ID."
                log.warning("Skipping Cloudflare provider: account ID is invalid")
            elif settings.cloudflare_model != "@cf/meta/llama-3.3-70b-instruct-fp8-fast":
                self.problem = "Cloudflare model is outside the approved Workers Free allowlist."
                log.warning("Skipping Cloudflare provider: model is outside the approved Workers Free allowlist")
            else:
                self.providers.append(
                    Provider(
                        "cloudflare",
                        settings.cloudflare_model,
                        settings.cloudflare_api_token,
                        settings.ai_daily_requests,
                        f"https://api.cloudflare.com/client/v4/accounts/{settings.cloudflare_account_id}/ai/v1",
                        {},
                        settings.ai_request_timeout_seconds,
                    )
                )
        builtin = (
            ("gemini", settings.gemini_api_key, settings.gemini_base_url, settings.gemini_model),
            ("cerebras", settings.cerebras_api_key, settings.cerebras_base_url, settings.cerebras_model),
            ("nvidia", settings.nvidia_api_key, settings.nvidia_base_url, settings.nvidia_model),
        )
        for name, key, base_url, model in builtin:
            if key:
                self.providers.append(Provider(name, model, key, settings.ai_daily_requests, base_url.rstrip("/"), {}, settings.ai_request_timeout_seconds))
        existing = {p.name for p in self.providers}
        for extra in parse_extra_providers(
            settings.extra_ai_providers_json,
            local_mode=settings.auth_mode == "local" and settings.data_backend == "sqlite",
        ):
            if extra.name in existing:
                log.warning("Skipping extra AI provider %s: duplicate provider name", extra.name)
                continue
            self.providers.append(Provider(extra.name, extra.model, extra.api_key, settings.ai_daily_requests, extra.base_url, extra.extra_headers, extra.timeout_seconds))
            existing.add(extra.name)
        order = [name.strip() for name in settings.ai_provider_order.split(",") if name.strip()]
        if not order:
            order = [
                "numes", "cloudflare", "freellmapi", "groq", "openrouter",
                "gemini", "cerebras", "nvidia",
            ]
        if any(provider.name == "numes" for provider in self.providers):
            order = ["numes", *(name for name in order if name != "numes")]
        if order:
            by_name = {p.name: p for p in self.providers}
            self.providers = [by_name[name] for name in order if name in by_name]
            self.providers += [p for p in by_name.values() if p.name not in order]
        if not self.providers:
            self.problem = self.problem or "Add a Groq, OpenRouter, or Cloudflare key to the server .env file to enable AI."
        else:
            self.problem = ""

    @property
    def configured(self):
        return bool(self.providers) and not self.problem

    def require(self):
        if not self.configured:
            raise ValueError(self.problem)

    def fingerprint(self, provider):
        return hashlib.sha256((provider.model + provider.key).encode()).hexdigest()

    def state(self, provider):
        value = self.repo.get(self.OWNER, "providers", provider.name) or {
            "id": provider.name
        }
        fingerprint = self.fingerprint(provider)
        if value.get("fingerprint") != fingerprint:
            value = {
                "id": provider.name,
                "revision": value.get("revision", 0),
                "fingerprint": fingerprint,
            }
        day = datetime.fromtimestamp(self.clock(), timezone.utc).date().isoformat()
        if value.get("day") != day:
            value.update(day=day, used=0)
        return value

    def reserve(self, provider):
        # CAS also protects shared quotas across multiple Python/Celery processes.
        from ..repository import Conflict

        for _ in range(8):
            value = self.state(provider)
            now = self.clock()
            retry_at = value.get("retry_at", 0)
            if retry_at > now:
                cooldown_limit = 300 if value.get("failure_reason") == "authentication" else 15 if value.get("failure_reason") == "invalid_output" else 60
                if retry_at > now + cooldown_limit:
                    try:
                        self.repo.put(
                            self.OWNER,
                            "providers",
                            {**value, "retry_at": now + cooldown_limit},
                            expected=value.get("revision", 0),
                        )
                    except Conflict:
                        continue
                    value = self.state(provider)
                    retry_at = value.get("retry_at", 0)
                if retry_at > now:
                    return False
            if value.get("used", 0) >= provider.daily_limit:
                return False
            try:
                self.repo.put(
                    self.OWNER,
                    "providers",
                    {**value, "used": value.get("used", 0) + 1, "disabled": False},
                    expected=value.get("revision", 0),
                )
                return True
            except Conflict:
                continue
        return False

    def cooldown(self, provider, seconds=60, disabled=False, reason="unavailable"):
        from ..repository import Conflict

        for _ in range(8):
            value = self.state(provider)
            try:
                self.repo.put(
                    self.OWNER,
                    "providers",
                    {
                        **value,
                        "retry_at": max(
                            value.get("retry_at", 0), self.clock() + seconds
                        ),
                        "disabled": disabled,
                        "failure_reason": reason,
                    },
                    expected=value.get("revision", 0),
                )
                return
            except Conflict:
                continue

    def record_health(self, provider, *, latency_ms=None, status=None, failure=None):
        from ..repository import Conflict

        for _ in range(8):
            value = self.state(provider)
            update = {
                **value,
                "health": "unavailable" if failure else "healthy",
                "last_status": status,
                "failure_count": value.get("failure_count", 0) + 1 if failure else 0,
            }
            if latency_ms is not None:
                update["last_latency_ms"] = latency_ms
            if failure:
                update["failure_reason"] = failure
            else:
                update.pop("failure_reason", None)
                update.pop("retry_at", None)
                update["disabled"] = False
            try:
                self.repo.put(self.OWNER, "providers", update, expected=value.get("revision", 0))
                return
            except Conflict:
                continue

    def status(self):
        providers = []
        for p in self.providers if self.configured else []:
            value = self.state(p)
            provider_status = {
                    "name": p.name,
                    "model": p.model,
                    "requests_used": value.get("used", 0),
                    "daily_cap": p.daily_limit,
                    "retry_at": value.get("retry_at"),
                    "disabled": bool(value.get("disabled") and value.get("retry_at", 0) > self.clock()),
                    "health": value.get("health", "unknown"),
                    "failure_reason": value.get("failure_reason"),
                    "last_status": value.get("last_status"),
                    "failure_count": value.get("failure_count", 0),
                    "last_latency_ms": value.get("last_latency_ms"),
                }
            if p.name == "freellmapi" and (p.base_url, p.model) in self.model_checks:
                provider_status["model_verified"] = self.model_checks[(p.base_url, p.model)][1]
            if p.name == "freellmapi":
                if provider_status["health"] == "unavailable":
                    self.freellmapi_diagnostic.update(status="unreachable", message="FreeLLMAPI is unreachable or rejected the request; the gateway will use the next provider.")
                elif provider_status["health"] == "healthy":
                    self.freellmapi_diagnostic.update(status="active", message="FreeLLMAPI responded successfully.")
                self.freellmapi_diagnostic["last_latency_ms"] = provider_status["last_latency_ms"]
            providers.append(provider_status)
        state = "unconfigured"
        message = self.problem
        retry_at = None
        if self.configured:
            now = self.clock()
            usable = [
                p
                for p in providers
                if not p["disabled"]
                and p["requests_used"] < p["daily_cap"]
                and not (p["retry_at"] or 0) > now
            ]
            retry_times = [
                p["retry_at"]
                for p in providers
                if p["retry_at"] and p["retry_at"] > now
            ]
            retry_at = min(retry_times) if retry_times else None
            if usable:
                state = "ready"
                message = "Free-tier AI is ready. Provider quotas may still apply."
            elif all(p["disabled"] for p in providers):
                state = "disabled"
                message = "The configured AI providers need attention. Check the server keys and provider access."
            elif all(
                p["requests_used"] >= p["daily_cap"]
                or (
                    (p["retry_at"] or 0) > now
                    and (p.get("failure_reason") == "quota" or p.get("last_status") == 429)
                )
                for p in providers
            ):
                state = "cooling_down"
                message = "Free-tier AI quota is temporarily exhausted. Requests retry automatically when a provider becomes available."
            else:
                state = "unavailable"
                message = "AI providers could not complete the request. Your work is saved and retries continue automatically when a provider recovers."
        return {
            "configured": self.configured,
            "primary_provider": self.providers[0].name if self.configured else None,
            "numes_configured": self.configured and any(p.name == "numes" for p in self.providers),
            "numes_primary": self.configured and bool(self.providers) and self.providers[0].name == "numes",
            "state": state,
            "free_only": True,
            "message": message,
            "retry_at": retry_at,
            "providers": providers,
            "freellmapi": {**self.freellmapi_diagnostic},
            "fallback_order": [p.name for p in self.providers],
        }

    def retry_seconds(self, response):
        raw = response.headers.get("retry-after", "60")
        try:
            return max(1, min(86400, int(float(raw))))
        except ValueError:
            try:
                return max(
                    1,
                    min(
                        86400,
                        int(parsedate_to_datetime(raw).timestamp() - self.clock()),
                    ),
                )
            except (ValueError, TypeError, OverflowError):
                return 60

    def _model_state_key(self, provider, model):
        digest = hashlib.sha256(f"{provider.name}:{model}".encode()).hexdigest()[:16]
        return f"model_{digest}"

    def _model_in_cooldown(self, provider, model):
        value = self.repo.get(self.OWNER, "providers", self._model_state_key(provider, model)) or {}
        now = self.clock()
        retry_at = value.get("retry_at", 0)
        return retry_at > now and retry_at <= now + 30

    def _cooldown_model(self, provider, model, seconds=25, reason="upstream"):
        from ..repository import Conflict

        key = self._model_state_key(provider, model)
        bounded = max(5, min(30, int(seconds)))
        for _ in range(6):
            value = self.repo.get(self.OWNER, "providers", key) or {"id": key}
            try:
                self.repo.put(
                    self.OWNER,
                    "providers",
                    {
                        **value,
                        "id": key,
                        "retry_at": self.clock() + bounded,
                        "failure_reason": reason,
                    },
                    expected=value.get("revision", 0),
                )
                return
            except Conflict:
                continue

    def _clear_model_cooldown(self, provider, model):
        from ..repository import Conflict

        key = self._model_state_key(provider, model)
        value = self.repo.get(self.OWNER, "providers", key)
        if not value or not value.get("retry_at"):
            return
        for _ in range(6):
            latest = self.repo.get(self.OWNER, "providers", key)
            if not latest:
                return
            try:
                self.repo.put(
                    self.OWNER,
                    "providers",
                    {**latest, "retry_at": 0, "failure_reason": None},
                    expected=latest.get("revision", 0),
                )
                return
            except Conflict:
                continue

    def _configured_numes_fallback_models(self, primary_model):
        raw = getattr(self.settings, "numes_fallback_models", "") or ""
        models = []
        seen = {primary_model}
        for part in raw.split(","):
            model_id = part.strip()
            if not model_id or model_id in seen:
                continue
            # Strictly enforce :free suffix so fallback never touches paid Numes endpoints.
            if not model_id.endswith(":free"):
                log.warning("Skipping non-free Numes fallback model candidate")
                continue
            seen.add(model_id)
            models.append(model_id)
        return models

    def _fetch_numes_catalog(self, provider, timeout_seconds=2.5):
        if provider.name != "numes":
            return [], {}
        cache_key = (provider.base_url, provider.key)
        now = self.clock()
        with self.lock:
            cached = self._numes_models_cache.get(cache_key)
            if cached and now < cached[0]:
                return list(cached[1]), dict(cached[2])
        if not getattr(self.settings, "numes_discover_free_models", True):
            return [], (dict(cached[2]) if cached else {})
        client_timeout = max(0.5, min(float(timeout_seconds), 2.5))
        discovered = []
        capabilities = {}
        ttl = 30
        try:
            with httpx.Client(
                transport=self.transport,
                timeout=httpx.Timeout(client_timeout, connect=min(2.0, client_timeout)),
                verify=ssl.create_default_context(),
                follow_redirects=False,
            ) as client:
                response = client.get(
                    f"{provider.base_url}/models",
                    params={"output_modalities": "text", "sort": "pricing-low-to-high"},
                    headers={"Authorization": f"Bearer {provider.key}"},
                )
            if response.status_code == 200:
                models = response.json().get("data")
                if isinstance(models, list):
                    ttl = getattr(self.settings, "numes_models_cache_seconds", 300)
                    for item in models:
                        if not isinstance(item, dict):
                            continue
                        model_id = str(item.get("id") or "").strip()
                        if not model_id.endswith(":free"):
                            continue
                        arch = item.get("architecture") or {}
                        modalities = arch.get("output_modalities") if isinstance(arch, dict) else None
                        if isinstance(modalities, list) and modalities and "text" not in modalities:
                            continue
                        params = set(item.get("supported_parameters") or [])
                        reasoning = item.get("reasoning") if isinstance(item.get("reasoning"), dict) else None
                        capabilities[model_id] = {
                            "supported_parameters": params,
                            "reasoning": reasoning,
                        }
                        if model_id not in discovered:
                            discovered.append(model_id)
        except (httpx.HTTPError, ValueError, TypeError):
            pass
        with self.lock:
            self._numes_models_cache[cache_key] = (
                self.clock() + ttl,
                list(discovered),
                dict(capabilities),
            )
        return discovered, capabilities

    def _numes_capabilities(self, provider, model):
        cache_key = (provider.base_url, provider.key)
        with self.lock:
            override = self._response_format_overrides.get((provider.name, model))
            cached = self._numes_models_cache.get(cache_key)
            caps = cached[2].get(model) if cached else None
        if override in {"json_schema", "json_object", "none"}:
            rf_mode = override
        elif caps is not None:
            params = caps.get("supported_parameters") or set()
            rf_mode = "json_schema" if "structured_outputs" in params else "json_object"
        elif "deepseek" in model.lower() or (
            model == self.settings.numes_model and "ergo" not in model.lower()
        ):
            rf_mode = "json_schema"
        else:
            rf_mode = "json_object"

        desired_effort = (getattr(self.settings, "numes_reasoning_effort", "none") or "none").strip().lower()
        reasoning_payload = None
        if desired_effort != "default":
            reasoning_meta = caps.get("reasoning") if caps else None
            if isinstance(reasoning_meta, dict):
                supported = [str(item).lower() for item in (reasoning_meta.get("supported_efforts") or [])]
                effort = next(
                    (c for c in (desired_effort, "none", "low") if not supported or c in supported),
                    supported[0] if supported else None,
                )
                if effort:
                    reasoning_payload = {"effort": effort, "exclude": True}
            elif caps is None and (model.startswith("deepseek/") or "r1" in model.lower()):
                effort = desired_effort if desired_effort in {"none", "low", "medium", "high"} else "none"
                reasoning_payload = {"effort": effort, "exclude": True}
        return rf_mode, reasoning_payload

    def request(self, provider, instructions, prompt, schema=None, max_tokens=None, timeout_seconds=None):
        max_tokens = max_tokens or self.settings.ai_max_output_tokens
        deadline = time.monotonic() + timeout_seconds if timeout_seconds else None
        messages = [
                {"role": "system", "content": instructions},
                {"role": "user", "content": prompt},
            ]
        response_format = {"type": "json_object"}
        extra_payload = {}
        if provider.name == "numes":
            rf_mode, reasoning_payload = self._numes_capabilities(provider, provider.model)
            if reasoning_payload is not None:
                extra_payload["reasoning"] = reasoning_payload
            if rf_mode == "none":
                response_format = None
            elif rf_mode == "json_schema" and schema is not None:
                response_format = _strict_json_schema_format(schema)
        elif provider.name == "freellmapi" and schema is not None:
            response_format = _strict_json_schema_format(schema)
        if provider.name == "freellmapi":
            model_key = (provider.base_url, provider.model)
            model_check = self.model_checks.get(model_key)
            if model_check is None or time.monotonic() - model_check[0] >= 300:
                model_available = self.check_model(provider, timeout_seconds)
                self.model_checks[model_key] = (time.monotonic(), model_available)
            else:
                model_available = model_check[1]
            if model_available is False:
                return httpx.Response(404, json={"error": "Configured model is unavailable"})
            if deadline is not None:
                timeout_seconds = deadline - time.monotonic()
                if timeout_seconds <= 0:
                    return httpx.Response(408, json={"error": "Provider timeout"})
        if provider.name == "groq":
            extra_payload["reasoning_effort"] = "low"
        elif provider.name == "openrouter":
            extra_payload["provider"] = {
                "max_price": {"prompt": 0, "completion": 0, "request": 0},
                "allow_fallbacks": False,
            }
        stream_limits = getattr(self._stream_budget, "current", None) or {}
        return OpenAICompatibleClient(provider, self.transport).complete(
            messages,
            temperature=0.2,
            max_tokens=max_tokens,
            response_format=response_format,
            extra_payload=extra_payload,
            timeout_seconds=timeout_seconds,
            stream=provider.name in {"freellmapi", "numes"},
            first_token_timeout_seconds=stream_limits.get("first_token_timeout_seconds"),
            idle_timeout_seconds=stream_limits.get("idle_timeout_seconds"),
        )

    def check_model(self, provider, timeout_seconds=None):
        """Return availability when /models is supported, otherwise leave it unverified."""
        client_timeout = min(5, timeout_seconds or provider.timeout_seconds)
        headers = {"Authorization": f"Bearer {provider.key}"}
        try:
            with httpx.Client(
                transport=self.transport,
                timeout=httpx.Timeout(client_timeout, connect=min(3, client_timeout)),
                verify=ssl.create_default_context(),
                follow_redirects=False,
            ) as client:
                response = client.get(f"{provider.base_url}/models", headers=headers)
            if response.status_code != 200:
                return None
            models = response.json().get("data")
            if not isinstance(models, list):
                return None
            return provider.model == "auto" or any(
                isinstance(model, dict) and model.get("id") == provider.model
                for model in models
            )
        except (httpx.HTTPError, ValueError, TypeError):
            return None

    def complete(self, schema, system, prompt, validate=None, max_tokens=None):
        self.require()
        check = getattr(self, "permission_check", None)
        if check and not any(check(p.name) for p in self.providers):
            raise ValueError(
                "AI sharing permission changed. Please review your provider permissions."
            )
        instructions = (
            system
            + "\nReturn ONLY one JSON object matching this schema. Do not wrap it in markdown.\n"
            + json.dumps(schema.model_json_schema())
        )
        retry = []
        invalid_output = False
        started = self.clock()
        # Reserve headroom inside Vercel's 60s function limit while letting active streams finish cleanly.
        deadline = started + min(46, self.settings.ai_request_timeout_seconds)
        providers = [p for p in self.providers if not check or check(p.name)]
        attempt_cap_setting = float(getattr(self.settings, "ai_attempt_timeout_seconds", 24))
        first_token_cap_setting = float(getattr(self.settings, "ai_first_token_timeout_seconds", 12))
        stream_idle_setting = float(getattr(self.settings, "ai_stream_idle_timeout_seconds", 12))

        def remaining_seconds():
            return deadline - self.clock()

        def response_error_info(resp):
            if resp is None:
                return None, None
            try:
                body = resp.json()
            except (ValueError, TypeError):
                return None, None
            code, err_type, _ = _extract_error_envelope(body)
            return code, err_type

        def classify_http_failure(resp, target_provider=None):
            if resp is None:
                cooldown = 3 if (target_provider and target_provider.name == "numes") else 60
                return None, "network", cooldown, False
            if resp.status_code in (401, 402, 403):
                failure = "quota" if resp.status_code == 402 else "authentication"
                return resp.status_code, failure, 300, True
            if resp.status_code in (408, 429, 500, 502, 503, 504):
                explicit_retry = "retry-after" in resp.headers
                if target_provider and target_provider.name == "numes" and not explicit_retry:
                    cooldown = 3
                else:
                    cooldown = min(60, self.retry_seconds(resp))
                failure = "quota" if resp.status_code == 429 else "upstream"
                return resp.status_code, failure, cooldown, False
            return resp.status_code, "upstream", 300, False

        def send(
            target_provider,
            request_prompt,
            category,
            has_more_candidates=False,
            max_attempts_override=None,
            max_tokens_override=None,
        ):
            """Smart bounded retry loop: quick retries on fast blips, instant failover on stalls or key errors."""
            max_attempts = max_attempts_override if max_attempts_override is not None else 2
            downgraded_rf = False
            for attempt in range(1, max_attempts + 1):
                remaining = remaining_seconds()
                if remaining <= 0.5:
                    log.info(
                        "AI retry telemetry provider=%s model=%s attempt=%s category=deadline_cutoff",
                        target_provider.name,
                        target_provider.model,
                        attempt,
                    )
                    return None
                is_stream_provider = target_provider.name in {"freellmapi", "numes"}
                if is_stream_provider:
                    # Streaming callers use first-token timeout for stall protection, so active streams get full remaining budget.
                    per_call_cap = min(float(target_provider.timeout_seconds), remaining)
                    first_token_limit = (
                        (min(5.0, first_token_cap_setting) if target_provider.name == "numes" and target_provider.model != self.settings.numes_model else first_token_cap_setting)
                        if has_more_candidates
                        else None
                    )
                    idle_limit = stream_idle_setting if has_more_candidates else None
                else:
                    per_call_cap = min(
                        float(target_provider.timeout_seconds),
                        attempt_cap_setting if has_more_candidates else float(target_provider.timeout_seconds),
                        remaining,
                    )
                    first_token_limit = None
                    idle_limit = None
                timeout_arg = max(1, int(round(per_call_cap)))
                attempt_started = self.clock()
                self._stream_budget.current = (
                    {
                        "first_token_timeout_seconds": first_token_limit,
                        "idle_timeout_seconds": idle_limit,
                    }
                    if is_stream_provider
                    else None
                )
                try:
                    response = self.request(
                        target_provider,
                        instructions,
                        request_prompt,
                        schema,
                        max_tokens_override or max_tokens,
                        timeout_seconds=timeout_arg,
                    )
                except httpx.TimeoutException:
                    failure_category = "timeout"
                    response = None
                    err_type = None
                except httpx.HTTPError:
                    failure_category = "timeout"
                    response = None
                    err_type = None
                else:
                    response = _normalize_error_response(response)
                    failure_category = category
                    _, err_type = response_error_info(response)
                    if response.status_code in (401, 402, 403):
                        log.info(
                            "AI retry telemetry provider=%s model=%s attempt=%s category=auth retry=false",
                            target_provider.name,
                            target_provider.model,
                            attempt,
                        )
                        return response
                    if (
                        response.status_code == 400
                        and target_provider.name == "numes"
                        and not downgraded_rf
                    ):
                        # Automatically downgrade response_format if a Numes model rejects json_schema/json_object.
                        cur_mode, _ = self._numes_capabilities(target_provider, target_provider.model)
                        next_mode = "json_object" if cur_mode == "json_schema" else "none" if cur_mode == "json_object" else None
                        if next_mode:
                            downgraded_rf = True
                            with self.lock:
                                self._response_format_overrides[(target_provider.name, target_provider.model)] = next_mode
                            continue
                    if response.status_code == 404:
                        return response
                    if response.status_code not in (408, 429, 500, 502, 503, 504):
                        return response
                    failure_category = "rate_limit" if response.status_code == 429 else "timeout"
                finally:
                    self._stream_budget.current = None
                attempt_elapsed = max(0.0, self.clock() - attempt_started)
                has_retry_after = response is not None and "retry-after" in response.headers
                retry_after = self.retry_seconds(response) if has_retry_after else 60
                overloaded_capacity = (
                    target_provider.name == "numes"
                    and response is not None
                    and response.status_code == 429
                    and err_type in {"provider_overloaded", "provider_rate_limited", "account_capacity"}
                )
                slow_stall = attempt_elapsed >= 4.0
                if (
                    attempt == max_attempts
                    or remaining_seconds() <= 0.5
                    or (has_more_candidates and (overloaded_capacity or slow_stall))
                ):
                    log.info(
                        "AI retry telemetry provider=%s model=%s attempt=%s category=%s retry=false",
                        target_provider.name,
                        target_provider.model,
                        attempt,
                        failure_category,
                    )
                    log.warning(
                        "AI provider %s (%s) transient failure category=%s; trying next candidate",
                        target_provider.name,
                        target_provider.model,
                        failure_category,
                    )
                    return response
                wait = (
                    retry_after
                    if (has_retry_after and retry_after <= 2)
                    else 0.15 * (2 ** (attempt - 1)) + random.uniform(0, 0.1)
                )
                if wait >= remaining_seconds() - 0.5:
                    log.info(
                        "AI retry telemetry provider=%s model=%s attempt=%s category=deadline_cutoff",
                        target_provider.name,
                        target_provider.model,
                        attempt,
                    )
                    return response
                log.info(
                    "AI retry telemetry provider=%s model=%s attempt=%s category=%s retry=true",
                    target_provider.name,
                    target_provider.model,
                    attempt,
                    failure_category,
                )
                time.sleep(wait)
            return None

        def parse_and_validate(response):
            stage = "provider response"
            try:
                data = response.json()
                choice = data["choices"][0]
                if choice.get("finish_reason") == "content_filter":
                    raise AIRefused(
                        "The provider declined this request. Try a different study question."
                    )
                if choice.get("finish_reason") == "length":
                    raise ValueError("Output truncated at token limit")
                if choice.get("finish_reason") != "stop":
                    raise ValueError("Incomplete answer")
                raw = choice["message"]["content"]
                if not raw or not raw.strip():
                    raise ValueError("Empty model response")
                stage = "json parsing"
                parsed = normalize_structured_output(schema, parse_json_object(raw))
                stage = "schema validation"
                result = schema.model_validate(parsed).model_dump()
                if validate:
                    stage = "source validation"
                    validate(result)
                return result, stage, None
            except AIRefused:
                raise
            except (ValueError, ValidationError, KeyError, IndexError, TypeError) as error:
                return None, stage, error

        def run_candidate(target_provider, has_more_candidates, max_attempts_override=None):
            """Execute send + single structured-output repair for one provider/model candidate."""
            nonlocal invalid_output
            current_max_tokens = max_tokens or self.settings.ai_max_output_tokens
            response = send(
                target_provider,
                prompt,
                "network",
                has_more_candidates=has_more_candidates,
                max_attempts_override=max_attempts_override,
                max_tokens_override=current_max_tokens,
            )
            if response is None or response.status_code != 200:
                status_code, reason, cooldown_s, abort_group = classify_http_failure(response, target_provider)
                if response is not None:
                    log.warning(
                        "AI provider %s (%s) returned HTTP %s; trying next candidate",
                        target_provider.name,
                        target_provider.model,
                        response.status_code,
                    )
                return None, (status_code, reason, cooldown_s, abort_group)

            repair_category = "parse"
            for repair_attempt in range(2):
                result, validation_stage, error = parse_and_validate(response)
                if error is None:
                    result["_ai"] = {"provider": target_provider.name, "model": target_provider.model}
                    if repair_attempt:
                        log.info(
                            "AI retry telemetry provider=%s model=%s attempt=2 category=%s self_repair_succeeded=true",
                            target_provider.name,
                            target_provider.model,
                            repair_category,
                        )
                    log.info(
                        "AI provider %s (%s) served request with HTTP 200",
                        target_provider.name,
                        target_provider.model,
                    )
                    return result, None
                invalid_output = True
                if (
                    str(error) == "Output truncated at token limit"
                    and repair_attempt == 0
                    and current_max_tokens < 2400
                    and remaining_seconds() > 4
                ):
                    bumped = min(2400, current_max_tokens + 1000)
                    current_max_tokens = bumped
                    log.info(
                        "AI retry telemetry provider=%s model=%s attempt=2 category=parse token_budget_bump=%s",
                        target_provider.name,
                        target_provider.model,
                        bumped,
                    )
                    response = send(
                        target_provider,
                        prompt,
                        "parse",
                        has_more_candidates=has_more_candidates,
                        max_attempts_override=1,
                        max_tokens_override=bumped,
                    )
                    if response is not None and response.status_code == 200:
                        continue
                    return None, classify_http_failure(response, target_provider)
                if str(error) == "Empty model response" and repair_attempt == 0 and remaining_seconds() > 1:
                    log.info(
                        "AI retry telemetry provider=%s model=%s attempt=2 category=parse self_repair_succeeded=false empty_response_retry=true",
                        target_provider.name,
                        target_provider.model,
                    )
                    response = send(
                        target_provider,
                        prompt,
                        "parse",
                        has_more_candidates=has_more_candidates,
                        max_attempts_override=1,
                        max_tokens_override=current_max_tokens,
                    )
                    if response is not None and response.status_code == 200:
                        continue
                    return None, classify_http_failure(response, target_provider)

                reason = (
                    "unsupported_source_reference"
                    if str(error) == "Unsupported source reference"
                    else "invalid_map_connections"
                    if str(error) == "Invalid map connections"
                    else type(error).__name__
                )
                fields = ""
                if isinstance(error, ValidationError):
                    fields = ",".join(
                        sorted(
                            {
                                ".".join(str(part) for part in item["loc"] if not isinstance(part, int))
                                for item in error.errors()
                            }
                        )
                    )
                    reason = "schema_validation"
                repair_category = (
                    "source_grounding"
                    if "source" in validation_stage
                    else "schema"
                    if reason == "schema_validation"
                    else "parse"
                )
                log.warning(
                    "AI provider %s rejected structured output (stage=%s reason=%s fields=%s)",
                    target_provider.name,
                    validation_stage,
                    reason,
                    fields,
                )
                if repair_attempt == 0 and remaining_seconds() > 1:
                    repair_prompt = (
                        f"{prompt}\n\nYour previous JSON response was rejected at {validation_stage}. "
                        f"Validation summary: {reason}; invalid fields: {fields or 'response structure'}. "
                        "Return a corrected JSON object matching the schema exactly. Preserve all required "
                        "source/evidence grounding and use only the allowed IDs already listed in the prompt. "
                        "Do not add explanation, markdown, or any ID not present in that allowed list."
                    )
                    log.info(
                        "AI retry telemetry provider=%s model=%s attempt=2 category=%s self_repair_succeeded=false pending=true",
                        target_provider.name,
                        target_provider.model,
                        repair_category,
                    )
                    response = send(
                        target_provider,
                        repair_prompt,
                        "parse",
                        has_more_candidates=has_more_candidates,
                        max_attempts_override=1,
                        max_tokens_override=current_max_tokens,
                    )
                    if response is not None and response.status_code == 200:
                        continue
                    return None, classify_http_failure(response, target_provider)

                log.info(
                    "AI retry telemetry provider=%s model=%s attempt=2 category=%s self_repair_succeeded=false",
                    target_provider.name,
                    target_provider.model,
                    repair_category,
                )
                return None, (response.status_code, "invalid_output", 15, False)
            return None, (None, "invalid_output", 15, False)

        from dataclasses import replace as replace_provider

        for p_index, p in enumerate(providers):
            if remaining_seconds() <= 0.5:
                break
            with self.lock:
                if not self.reserve(p):
                    value = self.state(p)
                    invalid_output |= value.get("failure_reason") == "invalid_output"
                    retry.append(
                        max(
                            60,
                            value.get("retry_at", self.clock() + 3600) - self.clock(),
                        )
                    )
                    continue

            has_other_providers = p_index < len(providers) - 1
            provider_started = self.clock()
            if p.name != "numes":
                result, failure = run_candidate(p, has_more_candidates=has_other_providers)
                if result is not None:
                    self.record_health(
                        p,
                        latency_ms=round((self.clock() - provider_started) * 1000),
                        status=200,
                    )
                    return result
                last_status, last_reason, last_cooldown, _ = failure
                self.record_health(
                    p,
                    latency_ms=round((self.clock() - provider_started) * 1000),
                    status=last_status,
                    failure=last_reason,
                )
                self.cooldown(p, last_cooldown, reason=last_reason)
                retry.append(last_cooldown)
                continue

            static_models = [p.model, *self._configured_numes_fallback_models(p.model)]
            discover_enabled = bool(getattr(self.settings, "numes_discover_free_models", True))
            single_model_mode = len(static_models) == 1 and not discover_enabled
            numes_max_cycles = 1 if single_model_mode else max(1, int(getattr(self.settings, "numes_max_attempts", 6)))
            numes_budget = float(getattr(self.settings, "numes_retry_budget_seconds", 26))
            known_models = list(static_models)
            queue = [m for m in static_models if not self._model_in_cooldown(p, m)] or list(static_models)
            tried_round1 = set()
            stalled_fallbacks = set()
            catalog_checked = not discover_enabled
            last_status, last_reason, last_cooldown = None, "network", 3
            numes_tries = 0
            key_aborted = False

            # Cycle 1 walks primary -> fallback :free models -> /models discovery; additional rounds
            # continuously retry Numes #1 across responsive free models within budget.
            while remaining_seconds() > 0.5 and numes_tries < numes_max_cycles:
                if not queue:
                    if not catalog_checked and remaining_seconds() > 4.0:
                        catalog_checked = True
                        discovered, _ = self._fetch_numes_catalog(
                            p,
                            timeout_seconds=min(2.5, remaining_seconds() * 0.25),
                        )
                        for m in discovered:
                            if m not in known_models:
                                known_models.append(m)
                        new_candidates = [
                            m
                            for m in discovered
                            if m not in tried_round1 and not self._model_in_cooldown(p, m)
                        ] or [m for m in discovered if m not in tried_round1]
                        queue.extend(new_candidates)
                    if not queue:
                        if single_model_mode or last_reason == "invalid_output":
                            break
                        # Skip retrying secondary models that stalled silently in cycle 1 so budget goes to primary/backup.
                        retry_pool = [
                            m for m in known_models if m == p.model or m not in stalled_fallbacks
                        ] or list(known_models)
                        # Preserve >=20s headroom for Cloudflare backup if Numes stays throttled after round 1.
                        if has_other_providers and (
                            (self.clock() - provider_started) >= numes_budget
                            or remaining_seconds() <= 20.0
                        ):
                            break
                        backoff = min(1.5, 0.45 * max(1, numes_tries - len(known_models) + 1) + random.uniform(0.05, 0.2))
                        if backoff >= remaining_seconds() - (20.0 if has_other_providers else 1.0):
                            break
                        time.sleep(backoff)
                        next_model = retry_pool[numes_tries % len(retry_pool)]
                        queue.append(next_model)

                candidate_model = queue.pop(0)
                is_round1 = candidate_model not in tried_round1
                if is_round1:
                    tried_round1.add(candidate_model)
                numes_tries += 1
                target_provider = p if candidate_model == p.model else replace_provider(p, model=candidate_model)
                has_more_in_numes = (
                    (not single_model_mode and numes_tries < numes_max_cycles)
                    or bool(queue)
                    or (not catalog_checked and remaining_seconds() > 4.0)
                )
                has_more_candidates = has_more_in_numes or has_other_providers
                model_started = self.clock()
                result, failure = run_candidate(
                    target_provider,
                    has_more_candidates=has_more_candidates,
                    max_attempts_override=None if (single_model_mode or is_round1) else 1,
                )
                model_elapsed = max(0.0, self.clock() - model_started)
                if result is not None:
                    self._clear_model_cooldown(p, candidate_model)
                    self.record_health(
                        p,
                        latency_ms=round(model_elapsed * 1000),
                        status=200,
                    )
                    return result
                last_status, last_reason, last_cooldown, abort_group = failure
                if abort_group:
                    key_aborted = True
                    break
                if candidate_model != p.model and (last_status is None or last_status == 504) and model_elapsed >= 4.0:
                    stalled_fallbacks.add(candidate_model)
                if has_more_candidates and last_reason in {"network", "upstream", "quota", "invalid_output"}:
                    self._cooldown_model(p, candidate_model, seconds=min(5, last_cooldown), reason=last_reason)

            self.record_health(
                p,
                latency_ms=round((self.clock() - provider_started) * 1000),
                status=last_status,
                failure=last_reason,
            )
            self.cooldown(p, last_cooldown, reason=last_reason)
            retry.append(last_cooldown)
        if invalid_output:
            raise AIUnavailable(
                "The AI response did not pass source or format checks. Your request is saved for another attempt.",
                retry_after=min(retry or [60]),
            )
        raise AIUnavailable(retry_after=min(retry or [60]))
