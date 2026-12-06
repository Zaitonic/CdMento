from pathlib import Path
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=(ROOT / ".env", ROOT / "backend" / ".env"), extra="ignore"
    )
    auth_mode: str = "local"
    data_backend: str = "sqlite"
    data_dir: Path = ROOT / "backend" / "data"
    firebase_project_id: str = ""
    firebase_service_account_json: str = ""
    firebase_storage_bucket: str = ""
    google_client_id: str = ""
    brevo_api_key: str = ""
    brevo_sender_email: str = ""
    brevo_sender_name: str = "CdMento"
    app_base_url: str = "http://127.0.0.1:5173"
    openai_api_key: str = ""
    openai_model: str = "gpt-4.1-mini"
    numes_api_key: str = ""
    numes_base_url: str = "https://api.numes.ai/api/v1"
    numes_model: str = "deepseek/deepseek-v4.1-flash:free"
    numes_fallback_models: str = "amazon/ergo-1.0:free"
    numes_discover_free_models: bool = True
    numes_models_cache_seconds: int = Field(default=300, ge=10, le=3600)
    numes_reasoning_effort: str = "none"
    numes_max_attempts: int = Field(default=6, ge=1, le=20)
    numes_retry_budget_seconds: int = Field(default=26, ge=5, le=45)
    ai_enabled: bool = True
    ai_free_tier_confirmed: bool = False
    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-120b"
    openrouter_api_key: str = ""
    openrouter_model: str = ""
    cloudflare_api_token: str = ""
    cloudflare_account_id: str = ""
    cloudflare_model: str = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"
    cloudflare_free_tier_confirmed: bool = False
    freellmapi_enabled: bool = False
    freellmapi_api_key: str = ""
    freellmapi_base_url: str = "http://127.0.0.1:3001/v1"
    freellmapi_model: str = "ministral-8b-latest"
    freellmapi_free_tier_confirmed: bool = False
    gemini_api_key: str = ""
    gemini_base_url: str = "https://generativelanguage.googleapis.com/v1beta/openai/"
    gemini_model: str = "gemini-2.5-flash"
    cerebras_api_key: str = ""
    cerebras_base_url: str = "https://api.cerebras.ai/v1"
    cerebras_model: str = "gpt-oss-120b"
    nvidia_api_key: str = ""
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    nvidia_model: str = "meta/llama-3.3-70b-instruct"
    extra_ai_providers_json: str = ""
    ai_provider_order: str = ""
    ai_max_failover_attempts: int = Field(default=10, ge=1, le=100)
    ai_request_timeout_seconds: int = Field(default=60, ge=5, le=60)
    ai_attempt_timeout_seconds: int = Field(default=30, ge=5, le=45)
    ai_first_token_timeout_seconds: int = Field(default=14, ge=3, le=45)
    ai_stream_idle_timeout_seconds: int = Field(default=20, ge=3, le=45)
    semantic_scholar_api_key: str = ""
    serpapi_api_key: str = ""
    serper_api_key: str = ""
    ai_daily_requests: int = Field(default=100, ge=1, le=1000)
    ai_max_output_tokens: int = Field(default=2400, ge=512, le=4096)
    redis_url: str = ""
    max_upload_bytes: int = 10 * 1024 * 1024
    worker_enabled: bool = True
    ocr_enabled: bool = True
    ocr_max_pages: int = Field(default=100, ge=1, le=200)
    admin_emails: str = "lozadamarklaurence226@gmail.com"

    def validate_modes(self):
        if self.auth_mode not in ("local", "google", "firebase") or self.data_backend not in (
            "sqlite",
            "firestore",
        ):
            raise RuntimeError(
                "Use AUTH_MODE=local|google|firebase and DATA_BACKEND=sqlite|firestore."
            )
        if self.data_backend == "firestore" and not (
            self.firebase_project_id and self.firebase_service_account_json
        ):
            raise RuntimeError(
                "FIREBASE_PROJECT_ID and FIREBASE_SERVICE_ACCOUNT_JSON are required for Firestore."
            )
        if self.auth_mode == "google" and not self.google_client_id:
            raise RuntimeError("GOOGLE_CLIENT_ID is required for Google authentication.")


settings = Settings()
