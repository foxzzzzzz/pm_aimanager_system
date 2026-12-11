from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Literal, cast

import yaml
from pydantic import BaseModel, Field

REPOSITORY_ROOT = Path(__file__).resolve().parents[4]


class AppSettings(BaseModel):
    retrospective_config_path: Path = REPOSITORY_ROOT / "config" / "retrospectives.yaml"
    database_url: str
    manifest_paths: list[Path]
    import_storage_path: Path
    max_import_size_bytes: int
    allowed_import_extensions: list[str] = Field(default_factory=lambda: [".xlsx"])
    max_import_uncompressed_size_bytes: int = 100 * 1024 * 1024
    max_import_archive_entries: int = 2000
    import_timeout_seconds: float = 30
    storage_backend: Literal["local", "s3"] = "local"
    object_storage_endpoint: str | None = None
    object_storage_bucket: str | None = None
    object_storage_region: str = "us-east-1"
    object_storage_access_key: str | None = None
    object_storage_secret_key: str | None = None
    allow_development_wechat_login: bool = False
    wechat_app_id: str | None = None
    wechat_app_secret: str | None = None
    mobile_session_days: int = 30
    mobile_invitation_days: int = Field(default=7, ge=1, le=30)
    allow_invitation_only_binding: bool = False
    mobile_upcoming_days: int = Field(default=14, ge=1, le=90)
    wechat_invitation_page: str = Field(default="pages/index/index", min_length=1, pattern=r"^[^/]")
    wechat_invitation_env_version: Literal["release", "trial", "develop"] = "release"
    wechat_invitation_code_width: int = Field(default=430, ge=280, le=1280)
    llm_base_url: str = "https://api.openai.com/v1"
    llm_api_key: str | None = None
    llm_model: str = "provider-model-name"
    llm_timeout_seconds: int = 60
    llm_max_retries: int = 2
    llm_retry_base_delay_seconds: float = 0.5
    llm_retry_max_delay_seconds: float = 8
    llm_structured_output_mode: Literal["auto", "strict", "json"] = "auto"
    admin_api_token: str | None = None
    admin_actor_id: str = "pm-001"
    executive_admin_api_token: str | None = None
    executive_admin_actor_id: str = Field(default="system-admin", min_length=1, max_length=128)
    executive_invitation_days: int = Field(default=7, ge=1, le=30)
    phone_hmac_key: str | None = None
    phone_encryption_key: str | None = None
    redis_url: str = "redis://redis:6379/0"
    app_timezone: str = "Asia/Shanghai"
    notification_daily_scan_time: str = "09:00"
    notification_weekly_weekday: int = 1
    notification_weekly_time: str = "09:15"
    notification_due_soon_days: int = 3
    notification_weekly_days: int = 14
    notification_escalate_accountable_days: int = 2
    notification_escalate_manager_days: int = 5
    notification_daily_external_limit: int = 20
    wechat_subscription_template_id: str | None = None
    wechat_subscription_title_field: str = "thing1"
    wechat_subscription_body_field: str = "thing2"
    wechat_subscription_field_max_length: int = Field(default=20, ge=2, le=100)
    sms_enabled: bool = False
    sms_region: str = "ap-guangzhou"
    sms_sdk_app_id: str | None = None
    sms_sign_name: str | None = None
    sms_critical_template_id: str | None = None
    tencent_secret_id: str | None = None
    tencent_secret_key: str | None = None
    operations_notification_failure_window_hours: int = 24
    operations_notification_failure_threshold: int = 1
    operations_stale_pending_minutes: int = 10
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:15173"])

    @classmethod
    def from_environment(cls) -> AppSettings:
        config_path = Path(
            os.environ.get("APP_CONFIG_PATH", REPOSITORY_ROOT / "config" / "app.example.yaml")
        )
        config = _load_yaml(config_path)
        database_url = os.environ.get(
            "PROJECT_MANAGER_DATABASE_URL", str(config["database"]["url"])
        )
        manifest_paths = [
            _resolve_path(config_path, Path(value)) for value in config["imports"]["manifest_paths"]
        ]
        storage_path = Path(
            os.environ.get(
                "PROJECT_MANAGER_IMPORT_STORAGE_PATH",
                REPOSITORY_ROOT / "tmp" / "imports",
            )
        )
        max_size = int(config["imports"]["max_file_size_mb"]) * 1024 * 1024
        max_uncompressed_size = (
            int(config["imports"]["max_uncompressed_size_mb"]) * 1024 * 1024
        )
        object_storage = config["object_storage"]
        wechat = config["wechat"]
        llm = config["llm"]
        security = config["security"]
        executive_access = config.get("executive_access", {})
        notifications = config["notifications"]
        sms = config["sms"]
        operations = config["operations"]
        configured_origins = os.environ.get("PROJECT_MANAGER_CORS_ORIGINS")
        cors_origins = (
            [origin.strip() for origin in configured_origins.split(",") if origin.strip()]
            if configured_origins is not None
            else [str(origin) for origin in config["app"]["cors_origins"]]
        )
        return cls(
            retrospective_config_path=_resolve_path(
                config_path,
                Path(
                    config.get("retrospectives", {}).get(
                        "config_path", "config/retrospectives.yaml"
                    )
                ),
            ),
            database_url=database_url,
            manifest_paths=manifest_paths,
            import_storage_path=storage_path,
            max_import_size_bytes=max_size,
            allowed_import_extensions=[
                str(value).lower() for value in config["imports"]["allowed_extensions"]
            ],
            max_import_uncompressed_size_bytes=max_uncompressed_size,
            max_import_archive_entries=int(config["imports"]["max_archive_entries"]),
            import_timeout_seconds=float(config["imports"]["timeout_seconds"]),
            storage_backend=os.environ.get(
                "PROJECT_MANAGER_STORAGE_BACKEND", object_storage["backend"]
            ),
            object_storage_endpoint=os.environ.get(
                "PROJECT_MANAGER_S3_ENDPOINT", object_storage["endpoint"]
            ),
            object_storage_bucket=os.environ.get(
                "PROJECT_MANAGER_S3_BUCKET", object_storage["bucket"]
            ),
            object_storage_region=str(object_storage["region"]),
            object_storage_access_key=os.environ.get("PROJECT_MANAGER_S3_ACCESS_KEY"),
            object_storage_secret_key=os.environ.get("PROJECT_MANAGER_S3_SECRET_KEY"),
            allow_development_wechat_login=os.environ.get(
                "PROJECT_MANAGER_ALLOW_DEV_WECHAT_LOGIN", "false"
            ).lower()
            == "true",
            wechat_app_id=os.environ.get("WECHAT_APP_ID", wechat.get("app_id")),
            wechat_app_secret=os.environ.get("WECHAT_APP_SECRET"),
            mobile_session_days=int(wechat.get("session_days", 30)),
            mobile_invitation_days=int(
                os.environ.get(
                    "WECHAT_INVITATION_DAYS",
                    str(wechat.get("invitation_days", 7)),
                )
            ),
            allow_invitation_only_binding=os.environ.get(
                "WECHAT_ALLOW_INVITATION_ONLY_BINDING",
                str(wechat.get("allow_invitation_only_binding", False)),
            ).lower()
            == "true",
            mobile_upcoming_days=int(config["mobile"]["upcoming_days"]),
            wechat_invitation_page=os.environ.get(
                "WECHAT_INVITATION_PAGE",
                str(wechat.get("invitation_page", "pages/index/index")),
            ),
            wechat_invitation_env_version=cast(
                Literal["release", "trial", "develop"],
                os.environ.get(
                    "WECHAT_INVITATION_ENV_VERSION",
                    str(wechat.get("invitation_env_version", "release")),
                ),
            ),
            wechat_invitation_code_width=int(
                os.environ.get(
                    "WECHAT_INVITATION_CODE_WIDTH",
                    str(wechat.get("invitation_code_width", 430)),
                )
            ),
            llm_base_url=os.environ.get("LLM_BASE_URL", str(llm["base_url"])),
            llm_api_key=os.environ.get("LLM_API_KEY"),
            llm_model=os.environ.get("LLM_MODEL", str(llm["model"])),
            llm_timeout_seconds=int(llm["timeout_seconds"]),
            llm_max_retries=int(llm["max_retries"]),
            llm_retry_base_delay_seconds=float(llm["retry_base_delay_seconds"]),
            llm_retry_max_delay_seconds=float(llm["retry_max_delay_seconds"]),
            llm_structured_output_mode=llm["structured_output_mode"],
            admin_api_token=os.environ.get(str(security["admin_api_token_env"])),
            admin_actor_id=str(security["admin_actor_id"]),
            executive_admin_api_token=os.environ.get(
                str(executive_access.get("admin_api_token_env", "EXECUTIVE_ADMIN_API_TOKEN"))
            ),
            executive_admin_actor_id=str(executive_access.get("admin_actor_id", "system-admin")),
            executive_invitation_days=int(executive_access.get("invitation_days", 7)),
            phone_hmac_key=os.environ.get(str(security["phone_hmac_key_env"])),
            phone_encryption_key=os.environ.get(str(security["phone_encryption_key_env"])),
            redis_url=os.environ.get("PROJECT_MANAGER_REDIS_URL", str(config["redis"]["url"])),
            app_timezone=str(config["app"]["timezone"]),
            notification_daily_scan_time=str(notifications["daily_scan_time"]),
            notification_weekly_weekday=int(notifications["weekly_summary_weekday"]),
            notification_weekly_time=str(notifications["weekly_summary_time"]),
            notification_due_soon_days=int(notifications["due_soon_days"]),
            notification_weekly_days=int(notifications["weekly_summary_days"]),
            notification_escalate_accountable_days=int(
                notifications["escalate_to_accountable_after_days"]
            ),
            notification_escalate_manager_days=int(
                notifications["escalate_to_manager_after_days"]
            ),
            notification_daily_external_limit=int(
                notifications["daily_external_message_limit"]
            ),
            wechat_subscription_template_id=os.environ.get(
                "WECHAT_SUBSCRIPTION_TEMPLATE_ID", wechat.get("subscription_template_id")
            ),
            wechat_subscription_title_field=os.environ.get(
                "WECHAT_SUBSCRIPTION_TITLE_FIELD", str(wechat["subscription_title_field"])
            ),
            wechat_subscription_body_field=os.environ.get(
                "WECHAT_SUBSCRIPTION_BODY_FIELD", str(wechat["subscription_body_field"])
            ),
            wechat_subscription_field_max_length=int(
                os.environ.get(
                    "WECHAT_SUBSCRIPTION_FIELD_MAX_LENGTH",
                    str(wechat["subscription_field_max_length"]),
                )
            ),
            sms_enabled=os.environ.get("PROJECT_MANAGER_SMS_ENABLED", str(sms["enabled"])).lower()
            == "true",
            sms_region=os.environ.get("TENCENT_SMS_REGION", str(sms["region"])),
            sms_sdk_app_id=os.environ.get("TENCENT_SMS_SDK_APP_ID", str(sms["sdk_app_id"])),
            sms_sign_name=os.environ.get("TENCENT_SMS_SIGN_NAME", str(sms["sign_name"])),
            sms_critical_template_id=os.environ.get(
                "TENCENT_SMS_CRITICAL_TEMPLATE_ID", str(sms["critical_template_id"])
            ),
            tencent_secret_id=os.environ.get("TENCENT_SECRET_ID"),
            tencent_secret_key=os.environ.get("TENCENT_SECRET_KEY"),
            operations_notification_failure_window_hours=int(
                operations["notification_failure_window_hours"]
            ),
            operations_notification_failure_threshold=int(
                operations["notification_failure_threshold"]
            ),
            operations_stale_pending_minutes=int(operations["stale_pending_minutes"]),
            cors_origins=cors_origins,
        )


def _load_yaml(path: Path) -> dict[str, Any]:
    return dict(yaml.safe_load(path.read_text(encoding="utf-8")))


def _resolve_path(config_path: Path, configured_path: Path) -> Path:
    if configured_path.is_absolute():
        return configured_path
    for base in (Path.cwd(), config_path.parent.parent, REPOSITORY_ROOT):
        candidate = (base / configured_path).resolve()
        if candidate.exists():
            return candidate
    return (REPOSITORY_ROOT / configured_path).resolve()
