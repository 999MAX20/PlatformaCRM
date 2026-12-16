from pathlib import Path
from datetime import timedelta
from urllib.parse import quote
import json

import environ
from django.core.exceptions import ImproperlyConfigured

from config.local_connector_keys import LOCAL_KEY_ID, load_or_create_local_connector_keyring


BASE_DIR = Path(__file__).resolve().parent.parent

env = environ.Env(
    DEBUG=(bool, False),
    ALLOWED_HOSTS=(list, []),
    CORS_ALLOWED_ORIGINS=(list, []),
    CORS_ALLOW_CREDENTIALS=(bool, False),
    CSRF_TRUSTED_ORIGINS=(list, []),
    SECURE_SSL_REDIRECT=(bool, False),
    SESSION_COOKIE_SECURE=(bool, False),
    CSRF_COOKIE_SECURE=(bool, False),
    DB_CONN_MAX_AGE=(int, 60),
    SUPPORT_REQUIRES_GRANT=(bool, False),
    AUDIT_LOG_RETENTION_DAYS=(int, 365),
    LOG_LEVEL=(str, "INFO"),
    CELERY_TASK_DEFAULT_QUEUE=(str, "default"),
    CELERY_TASK_ALWAYS_EAGER=(bool, False),
    CELERY_TASK_STORE_EAGER_RESULT=(bool, False),
    AUTOMATIONS_RUN_INLINE=(bool, True),
    OUTBOUND_MESSAGES_RUN_INLINE=(bool, True),
    PAID_BETA_STAGING_SMOKE_GREEN=(bool, False),
    PAID_BETA_BROWSER_E2E_GREEN=(bool, False),
    PAID_BETA_BACKUP_RESTORE_DRILL_DONE=(bool, False),
    PAID_BETA_SUPPORT_GRANT_FLOW_TESTED=(bool, False),
    SOCIAL_AUTH_AUTO_CREATE_MERCHANT=(bool, True),
)
environ.Env.read_env(BASE_DIR / ".env")

SECRET_KEY = env("SECRET_KEY", default="change-me-in-production")
MEDICAL_DATA_KEYS = env("MEDICAL_DATA_KEYS", default="")
MEDICAL_DATA_ACTIVE_KEY_ID = env("MEDICAL_DATA_ACTIVE_KEY_ID", default="")
MEDICAL_READ_AUDIT_RESERVE = env("MEDICAL_READ_AUDIT_RESERVE", default="")
MEDICAL_IDENTITY_INDEX_KEY = env("MEDICAL_IDENTITY_INDEX_KEY", default="")
MEDICAL_IDENTITY_VERIFICATION_POLICIES = env("MEDICAL_IDENTITY_VERIFICATION_POLICIES", default="")
MEDICAL_REPRESENTATIVE_POLICIES = env("MEDICAL_REPRESENTATIVE_POLICIES", default="")
MEDICAL_TOOTH_SURFACE_POLICIES = env("MEDICAL_TOOTH_SURFACE_POLICIES", default="")
DENTAL_MEDICAL_RELEASE_ENABLED = env.bool("DENTAL_MEDICAL_RELEASE_ENABLED", default=False)
DENTAL_FINANCIAL_EVENTS_ENABLED = env.bool("DENTAL_FINANCIAL_EVENTS_ENABLED", default=False)
DEBUG = env("DEBUG")
ENVIRONMENT = env("ENVIRONMENT", default="development")
IS_PRODUCTION_LIKE_ENVIRONMENT = ENVIRONMENT in {"production", "staging"}
MEDICAL_SYNTHETIC_SIGNING_ENABLED = env.bool("MEDICAL_SYNTHETIC_SIGNING_ENABLED", default=False)
MEDICAL_SYNTHETIC_SIGNING_BUSINESS_ID = env.int("MEDICAL_SYNTHETIC_SIGNING_BUSINESS_ID", default=0)
MEDICAL_PATIENT_SMS_PILOT_ENABLED = env.bool("MEDICAL_PATIENT_SMS_PILOT_ENABLED", default=False)
MEDICAL_EGOV_PILOT_BUSINESS_ID = env.int("MEDICAL_EGOV_PILOT_BUSINESS_ID", default=0)
MEDICAL_EGOV_PILOT_GATEWAY_URL = env("MEDICAL_EGOV_PILOT_GATEWAY_URL", default="")
MEDICAL_EGOV_PILOT_GATEWAY_TOKEN = env("MEDICAL_EGOV_PILOT_GATEWAY_TOKEN", default="")
NCA_IDENTITY_JAVA_PATH = env("NCA_IDENTITY_JAVA_PATH", default="")
NCA_IDENTITY_CLASSPATH = env("NCA_IDENTITY_CLASSPATH", default="")
NCA_IDENTITY_POLICY_PATH = env("NCA_IDENTITY_POLICY_PATH", default="")
NCA_IDENTITY_POLICY_SHA256 = env("NCA_IDENTITY_POLICY_SHA256", default="")
MEDICAL_SMSC_API_KEY = env("MEDICAL_SMSC_API_KEY", default="")
MEDICAL_SMSC_SENDER = env("MEDICAL_SMSC_SENDER", default="")
MEDICAL_SYNTHETIC_ISSUANCE_ENABLED = env.bool("MEDICAL_SYNTHETIC_ISSUANCE_ENABLED", default=False)
MEDICAL_AI_POLICY = env.json("MEDICAL_AI_POLICY", default={})
MEDICAL_SPEECH_POLICY = env.json("MEDICAL_SPEECH_POLICY", default={})
MEDICAL_SPEECHKIT_API_KEY = env("MEDICAL_SPEECHKIT_API_KEY", default="")
ALLOW_DEMO_MERCHANT_FLOWS = env.bool("ALLOW_DEMO_MERCHANT_FLOWS", default=ENVIRONMENT != "production")
_CONNECTOR_CREDENTIAL_KEYS_FROM_ENV = env("CONNECTOR_CREDENTIAL_KEYS", default="")
if _CONNECTOR_CREDENTIAL_KEYS_FROM_ENV or IS_PRODUCTION_LIKE_ENVIRONMENT:
    CONNECTOR_CREDENTIAL_KEYS = _CONNECTOR_CREDENTIAL_KEYS_FROM_ENV
else:
    CONNECTOR_CREDENTIAL_KEYS = json.dumps(
        load_or_create_local_connector_keyring(),
        separators=(",", ":"),
    )
CONNECTOR_CREDENTIAL_ACTIVE_KEY_ID = env(
    "CONNECTOR_CREDENTIAL_ACTIVE_KEY_ID",
    default="" if IS_PRODUCTION_LIKE_ENVIRONMENT or _CONNECTOR_CREDENTIAL_KEYS_FROM_ENV else LOCAL_KEY_ID,
)
CONNECTOR_CREDENTIAL_ALLOW_LEGACY_DECRYPT = env.bool(
    "CONNECTOR_CREDENTIAL_ALLOW_LEGACY_DECRYPT",
    default=True,
)
ALLOWED_HOSTS = env("ALLOWED_HOSTS", default=["*"])
CORS_ALLOWED_ORIGINS = env("CORS_ALLOWED_ORIGINS", default=[])
CORS_ALLOW_CREDENTIALS = env("CORS_ALLOW_CREDENTIALS")
from corsheaders.defaults import default_headers

CORS_ALLOW_HEADERS = (*default_headers, "idempotency-key", "x-task-version", "x-zani-mfa-step-up")
CSRF_TRUSTED_ORIGINS = env("CSRF_TRUSTED_ORIGINS", default=[])


def build_database_url():
    explicit_url = env("DATABASE_URL", default="")
    if explicit_url:
        return explicit_url

    project_ref = env("SUPABASE_PROJECT_REF", default="")
    password = env("SUPABASE_DB_PASSWORD", default="")
    if not project_ref or not password:
        return f"sqlite:///{BASE_DIR / 'db.sqlite3'}"

    connection_mode = env("SUPABASE_DB_CONNECTION_MODE", default="pooler").lower()
    database_name = env("SUPABASE_DB_NAME", default="postgres")
    if connection_mode == "direct":
        username = env("SUPABASE_DB_USER", default="postgres")
        host = env("SUPABASE_DB_HOST", default=f"db.{project_ref}.supabase.co")
        port = env("SUPABASE_DB_PORT", default="5432")
    else:
        username = env("SUPABASE_DB_USER", default=f"postgres.{project_ref}")
        host = env("SUPABASE_DB_POOLER_HOST", default=env("SUPABASE_DB_HOST", default=""))
        region = env("SUPABASE_DB_REGION", default="")
        if not host and region:
            host = f"aws-0-{region}.pooler.supabase.com"
        port = env("SUPABASE_DB_PORT", default="6543")

    return "postgresql://{user}:{password}@{host}:{port}/{database}?sslmode=require".format(
        user=quote(username, safe=""),
        password=quote(password, safe=""),
        host=host,
        port=port,
        database=quote(database_name, safe=""),
    )

INSTALLED_APPS = [
    "apps.accounts.admin_config.MfaAdminConfig",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "corsheaders",
    "rest_framework",
    "rest_framework_simplejwt",
    "rest_framework_simplejwt.token_blacklist",
    "apps.accounts",
    "apps.activities",
    "apps.ai_core",
    "apps.automations",
    "apps.billing",
    "apps.bots",
    "apps.businesses",
    "apps.branches",
    "apps.clients",
    "apps.medical",
    "apps.procurement",
    "apps.payments",
    "apps.loyalty",
    "apps.crm",
    "apps.services",
    "apps.leads",
    "apps.scheduling",
    "apps.tasks",
    "apps.support",
    "apps.conversations",
    "apps.notifications",
    "apps.outreach",
    "apps.analytics",
    "apps.core",
    "apps.integrations",
    "apps.pricing",
    "apps.onboarding",
]

USE_S3 = env.bool("USE_S3", default=False)
if USE_S3:
    INSTALLED_APPS.append("storages")

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "apps.core.middleware.CorrelationIdMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

DATABASES = {"default": env.db_url_config(build_database_url())}
DEV_FULL_ACCESS_BUSINESS = (
    env("DEV_FULL_ACCESS_BUSINESS", default="").strip()
    if DEBUG and ENVIRONMENT == "local"
    and (DATABASES["default"]["ENGINE"] == "django.db.backends.sqlite3"
         or DATABASES["default"]["HOST"] in {"127.0.0.1", "::1", "localhost"})
    else ""
)
DEV_FULL_ACCESS_MEMBER_ID = env.int("DEV_FULL_ACCESS_MEMBER_ID", default=0) if DEV_FULL_ACCESS_BUSINESS else 0
DEV_APPOINTMENT_OVERVIEW_MEMBER_ID = env.int("DEV_APPOINTMENT_OVERVIEW_MEMBER_ID", default=0)
DATABASES["default"]["CONN_MAX_AGE"] = env("DB_CONN_MAX_AGE")

AUTH_USER_MODEL = "accounts.User"

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "UTC"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = env("STATIC_ROOT", default=str(BASE_DIR / "staticfiles"))
MEDIA_URL = env("MEDIA_URL", default="media/")
MEDIA_ROOT = env("MEDIA_ROOT", default=str(BASE_DIR / "media"))
PRIVATE_MEDIA_ROOT = env("PRIVATE_MEDIA_ROOT", default=str(BASE_DIR / "media" / "private"))
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

MAX_UPLOAD_SIZE_MB = env.int("MAX_UPLOAD_SIZE_MB", default=10)
CLAMD_HOST = env("CLAMD_HOST", default="127.0.0.1")
CLAMD_PORT = env.int("CLAMD_PORT", default=3310)
FILE_SCAN_TIMEOUT_SECONDS = env.int("FILE_SCAN_TIMEOUT_SECONDS", default=30)
FILE_SCAN_SIGNATURE_MAX_AGE_HOURS = env.int("FILE_SCAN_SIGNATURE_MAX_AGE_HOURS", default=72)
FILE_SCAN_LEASE_SECONDS = max(120, FILE_SCAN_TIMEOUT_SECONDS * 3)
IMPORT_MAX_ROWS = env.int("IMPORT_MAX_ROWS", default=5000)
IMPORT_MAX_COLUMNS = env.int("IMPORT_MAX_COLUMNS", default=256)
IMPORT_XLSX_MAX_ENTRIES = env.int("IMPORT_XLSX_MAX_ENTRIES", default=256)
IMPORT_XLSX_MAX_EXPANDED_MB = env.int("IMPORT_XLSX_MAX_EXPANDED_MB", default=20)
IMPORT_XLSX_MAX_COMPRESSION_RATIO = env.int("IMPORT_XLSX_MAX_COMPRESSION_RATIO", default=200)
EXPORT_SYNC_MAX_ROWS = env.int("EXPORT_SYNC_MAX_ROWS", default=5000)
EXPORT_MAX_ROWS = env.int("EXPORT_MAX_ROWS", default=100000)
REPORT_MAX_RANGE_DAYS = env.int("REPORT_MAX_RANGE_DAYS", default=366)
REPORT_EXPORT_SYNC_MAX_DAYS = env.int("REPORT_EXPORT_SYNC_MAX_DAYS", default=90)
EXPORT_STALE_SECONDS = env.int("EXPORT_STALE_SECONDS", default=900)
IMPORT_PREVIEW_ROWS = env.int("IMPORT_PREVIEW_ROWS", default=10)
ALLOWED_UPLOAD_EXTENSIONS = env.list(
    "ALLOWED_UPLOAD_EXTENSIONS",
    default=["jpg", "jpeg", "png", "webp", "pdf", "txt", "doc", "docx", "xls", "xlsx", "mp3", "ogg", "wav"],
)
ALLOWED_UPLOAD_CONTENT_TYPES = env.list(
    "ALLOWED_UPLOAD_CONTENT_TYPES",
    default=[
        "image/jpeg",
        "image/png",
        "image/webp",
        "application/pdf",
        "text/plain",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "audio/mpeg",
        "audio/ogg",
        "audio/wav",
    ],
)

if USE_S3:
    AWS_ACCESS_KEY_ID = env("AWS_ACCESS_KEY_ID", default="")
    AWS_SECRET_ACCESS_KEY = env("AWS_SECRET_ACCESS_KEY", default="")
    AWS_STORAGE_BUCKET_NAME = env("AWS_STORAGE_BUCKET_NAME", default="")
    AWS_S3_ENDPOINT_URL = env("AWS_S3_ENDPOINT_URL", default="")
    AWS_S3_REGION_NAME = env("AWS_S3_REGION_NAME", default="")
    AWS_QUERYSTRING_AUTH = env.bool("AWS_QUERYSTRING_AUTH", default=True)
    AWS_DEFAULT_ACL = None
    AWS_S3_FILE_OVERWRITE = False
    STORAGES = {
        "default": {
            "BACKEND": "storages.backends.s3.S3Storage",
            "OPTIONS": {
                "bucket_name": AWS_STORAGE_BUCKET_NAME,
                "endpoint_url": AWS_S3_ENDPOINT_URL or None,
                "region_name": AWS_S3_REGION_NAME or None,
                "access_key": AWS_ACCESS_KEY_ID or None,
                "secret_key": AWS_SECRET_ACCESS_KEY or None,
                "querystring_auth": AWS_QUERYSTRING_AUTH,
                "default_acl": AWS_DEFAULT_ACL,
                "file_overwrite": AWS_S3_FILE_OVERWRITE,
            },
        },
        "staticfiles": {
            "BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage",
        },
    }

AI_USAGE_LIMITS_ENABLED = env.bool("AI_USAGE_LIMITS_ENABLED", default=True)

REST_FRAMEWORK = {
    "EXCEPTION_HANDLER": "apps.core.exceptions.api_exception_handler",
    "DEFAULT_AUTHENTICATION_CLASSES": (
        "apps.accounts.authentication.SessionEpochJWTAuthentication",
    ),
    "DEFAULT_PERMISSION_CLASSES": (
        "rest_framework.permissions.IsAuthenticated",
    ),
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 50,
    "DEFAULT_THROTTLE_CLASSES": (
        "rest_framework.throttling.ScopedRateThrottle",
    ),
    "DEFAULT_THROTTLE_RATES": {
        "auth_login": env("AUTH_LOGIN_RATE", default="10/min"),
        "auth_admin_login": env("AUTH_ADMIN_LOGIN_RATE", default="5/min"),
        "auth_refresh": env("AUTH_REFRESH_RATE", default="30/min"),
        "auth_social": env("AUTH_SOCIAL_RATE", default="20/min"),
        "auth_signup": env("AUTH_SIGNUP_RATE", default="10/hour"),
        "auth_password_reset": env("AUTH_PASSWORD_RESET_RATE", default="5/hour"),
        "auth_password_change": env("AUTH_PASSWORD_CHANGE_RATE", default="5/min"),
        "auth_profile": "10/min",
        "auth_email_change": "5/hour",
        "auth_mfa": env("AUTH_MFA_RATE", default="10/min"),
        "public_api": env("PUBLIC_API_RATE", default="120/min"),
        "public_form": env("PUBLIC_FORM_RATE", default="60/min"),
        "public_widget": env("PUBLIC_WIDGET_RATE", default="120/min"),
        "integration_webhook": env("INTEGRATION_WEBHOOK_RATE", default="300/min"),
        "ai_assistant": env("AI_ASSISTANT_RATE", default="30/min") if AI_USAGE_LIMITS_ENABLED else None,
        "medical_patient_lookup": env("MEDICAL_PATIENT_LOOKUP_RATE", default="60/min"),
        "medical_patient_egov": "60/min",
        "medical_patient_sms": "60/min",
    },
}

SIMPLE_JWT = {
    "ROTATE_REFRESH_TOKENS": True,
    "BLACKLIST_AFTER_ROTATION": True,
    "UPDATE_LAST_LOGIN": True,
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=env.int("JWT_ACCESS_TOKEN_MINUTES", default=15)),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=env.int("JWT_REFRESH_TOKEN_DAYS", default=7)),
}

AUTH_REFRESH_COOKIE_NAME = env("AUTH_REFRESH_COOKIE_NAME", default="zani_refresh")
AUTH_REFRESH_COOKIE_PATH = env("AUTH_REFRESH_COOKIE_PATH", default="/api/auth/")
AUTH_REFRESH_COOKIE_SECURE = env.bool("AUTH_REFRESH_COOKIE_SECURE", default=IS_PRODUCTION_LIKE_ENVIRONMENT)
AUTH_REFRESH_COOKIE_SAMESITE = env("AUTH_REFRESH_COOKIE_SAMESITE", default="Lax")
AUTH_PRIVILEGED_MFA_REQUIRED = env.bool(
    "AUTH_PRIVILEGED_MFA_REQUIRED",
    default=IS_PRODUCTION_LIKE_ENVIRONMENT,
)
AUTH_MFA_ISSUER = env("AUTH_MFA_ISSUER", default="PlatformaCRM")
AUTH_MFA_CHALLENGE_SECONDS = env.int("AUTH_MFA_CHALLENGE_SECONDS", default=300)
AUTH_MFA_STEP_UP_SECONDS = env.int("AUTH_MFA_STEP_UP_SECONDS", default=300)

GOOGLE_OAUTH_CLIENT_IDS = env.list("GOOGLE_OAUTH_CLIENT_IDS", default=[])
GOOGLE_INTEGRATION_CLIENT_ID = env("GOOGLE_INTEGRATION_CLIENT_ID", default="")
GOOGLE_INTEGRATION_CLIENT_SECRET = env("GOOGLE_INTEGRATION_CLIENT_SECRET", default="")
GOOGLE_INTEGRATION_REDIRECT_URI = env("GOOGLE_INTEGRATION_REDIRECT_URI", default="")
GOOGLE_PICKER_API_KEY = env("GOOGLE_PICKER_API_KEY", default="")
GOOGLE_CLOUD_PROJECT_NUMBER = env("GOOGLE_CLOUD_PROJECT_NUMBER", default="")
APPLE_OAUTH_CLIENT_IDS = env.list("APPLE_OAUTH_CLIENT_IDS", default=[])
SOCIAL_AUTH_AUTO_CREATE_MERCHANT = env.bool("SOCIAL_AUTH_AUTO_CREATE_MERCHANT", default=True)

CELERY_BROKER_URL = env("REDIS_URL", default="redis://redis:6379/0")
CELERY_RESULT_BACKEND = CELERY_BROKER_URL
CACHES = {
    "default": env.cache_url_config(env("DJANGO_CACHE_URL", default=CELERY_BROKER_URL)),
}
CACHES["default"]["KEY_PREFIX"] = "platforma"
if CACHES["default"]["BACKEND"] == "django.core.cache.backends.redis.RedisCache":
    CACHES["default"].setdefault("OPTIONS", {}).update(socket_connect_timeout=2, socket_timeout=2)
if IS_PRODUCTION_LIKE_ENVIRONMENT and CACHES["default"]["BACKEND"] != "django.core.cache.backends.redis.RedisCache":
    raise ImproperlyConfigured("Staging and production require a shared Redis DJANGO_CACHE_URL.")
NOTIFICATION_EVENTS_ENABLED = env.bool("NOTIFICATION_EVENTS_ENABLED", default=False)
INBOX_EVENTS_ENABLED = env.bool("INBOX_EVENTS_ENABLED", default=IS_PRODUCTION_LIKE_ENVIRONMENT or NOTIFICATION_EVENTS_ENABLED)
NOTIFICATION_EVENTS_REDIS_URL = env("NOTIFICATION_EVENTS_REDIS_URL", default=CELERY_BROKER_URL)
NOTIFICATION_EVENTS_NAMESPACE = env("NOTIFICATION_EVENTS_NAMESPACE", default="platforma:notifications:v1")
CELERY_TASK_DEFAULT_QUEUE = env("CELERY_TASK_DEFAULT_QUEUE")
CELERY_TASK_ROUTES = {
    "apps.integrations.*": {"queue": "integrations"},
    "apps.pricing.*": {"queue": "integrations"},
    "pricing.*": {"queue": "integrations"},
    "apps.automations.*": {"queue": "automations"},
    "apps.notifications.*": {"queue": "notifications"},
    "apps.ai_core.*": {"queue": "ai"},
    "apps.core.import_export*": {"queue": "reports_exports"},
    "exports.*": {"queue": "reports_exports"},
}
CELERY_TASK_ACKS_LATE = env.bool("CELERY_TASK_ACKS_LATE", default=True)
CELERY_WORKER_PREFETCH_MULTIPLIER = env.int("CELERY_WORKER_PREFETCH_MULTIPLIER", default=1)
CELERY_TASK_ALWAYS_EAGER = env.bool("CELERY_TASK_ALWAYS_EAGER", default=False)
CELERY_TASK_STORE_EAGER_RESULT = env.bool("CELERY_TASK_STORE_EAGER_RESULT", default=False)
AUTOMATIONS_RUN_INLINE = env.bool("AUTOMATIONS_RUN_INLINE", default=True)
OUTBOUND_MESSAGES_RUN_INLINE = env.bool("OUTBOUND_MESSAGES_RUN_INLINE", default=True)
OUTBOUND_DELIVERY_INTERVAL_SECONDS = env.int("OUTBOUND_DELIVERY_INTERVAL_SECONDS", default=30)
OUTBOUND_DELIVERY_BATCH_SIZE = env.int("OUTBOUND_DELIVERY_BATCH_SIZE", default=100)
OUTBOUND_DELIVERY_MAX_ATTEMPTS = env.int("OUTBOUND_DELIVERY_MAX_ATTEMPTS", default=5)
OUTBOUND_DELIVERY_RETRY_BASE_SECONDS = env.int("OUTBOUND_DELIVERY_RETRY_BASE_SECONDS", default=30)
OUTBOUND_DELIVERY_RETRY_MAX_SECONDS = env.int("OUTBOUND_DELIVERY_RETRY_MAX_SECONDS", default=3600)
OUTBOUND_DELIVERY_STALE_LOCK_SECONDS = env.int("OUTBOUND_DELIVERY_STALE_LOCK_SECONDS", default=900)
CRM_COMMAND_IDEMPOTENCY_RETENTION_DAYS = env.int("CRM_COMMAND_IDEMPOTENCY_RETENTION_DAYS", default=7)
CRM_COMMAND_IDEMPOTENCY_LOCK_SECONDS = env.int("CRM_COMMAND_IDEMPOTENCY_LOCK_SECONDS", default=300)
CRM_COMMAND_IDEMPOTENCY_PRUNE_INTERVAL_SECONDS = env.int(
    "CRM_COMMAND_IDEMPOTENCY_PRUNE_INTERVAL_SECONDS",
    default=3600,
)
ROUTING_RUNTIME_INTERVAL_SECONDS = env.int("ROUTING_RUNTIME_INTERVAL_SECONDS", default=60)
ROUTING_RUNTIME_BATCH_SIZE = env.int("ROUTING_RUNTIME_BATCH_SIZE", default=100)
ROUTING_SLA_BATCH_SIZE = env.int("ROUTING_SLA_BATCH_SIZE", default=200)
NOTIFICATION_DELIVERY_BATCH_SIZE = env.int("NOTIFICATION_DELIVERY_BATCH_SIZE", default=100)
NOTIFICATION_DELIVERY_INTERVAL_SECONDS = env.int("NOTIFICATION_DELIVERY_INTERVAL_SECONDS", default=60)
NOTIFICATION_DELIVERY_STALE_LOCK_SECONDS = env.int("NOTIFICATION_DELIVERY_STALE_LOCK_SECONDS", default=900)
AUTOMATION_RUNTIME_INTERVAL_SECONDS = env.int("AUTOMATION_RUNTIME_INTERVAL_SECONDS", default=30)
AUTOMATION_STALE_LOCK_SECONDS = env.int("AUTOMATION_STALE_LOCK_SECONDS", default=900)
AI_QUEUE_LIVE_REQUESTS = env.bool("AI_QUEUE_LIVE_REQUESTS", default=True)
AI_JOB_INTERVAL_SECONDS = env.int("AI_JOB_INTERVAL_SECONDS", default=30)
PAID_BETA_STAGING_SMOKE_GREEN = env.bool("PAID_BETA_STAGING_SMOKE_GREEN", default=False)
PAID_BETA_BROWSER_E2E_GREEN = env.bool("PAID_BETA_BROWSER_E2E_GREEN", default=False)
PAID_BETA_BACKUP_RESTORE_DRILL_DONE = env.bool("PAID_BETA_BACKUP_RESTORE_DRILL_DONE", default=False)
PAID_BETA_SUPPORT_GRANT_FLOW_TESTED = env.bool("PAID_BETA_SUPPORT_GRANT_FLOW_TESTED", default=False)

SECURE_SSL_REDIRECT = env.bool("SECURE_SSL_REDIRECT", default=IS_PRODUCTION_LIKE_ENVIRONMENT)
SESSION_COOKIE_SECURE = env.bool("SESSION_COOKIE_SECURE", default=IS_PRODUCTION_LIKE_ENVIRONMENT)
CSRF_COOKIE_SECURE = env.bool("CSRF_COOKIE_SECURE", default=IS_PRODUCTION_LIKE_ENVIRONMENT)
SESSION_COOKIE_NAME = env("SESSION_COOKIE_NAME", default="sessionid")
CSRF_COOKIE_NAME = env("CSRF_COOKIE_NAME", default="csrftoken")
SECURE_PROXY_SSL_HEADER_VALUE = env("SECURE_PROXY_SSL_HEADER", default="")
SECURE_PROXY_SSL_HEADER = (
    tuple(SECURE_PROXY_SSL_HEADER_VALUE.split(",", 1))
    if SECURE_PROXY_SSL_HEADER_VALUE
    else None
)
SECURE_HSTS_SECONDS = env.int("SECURE_HSTS_SECONDS", default=0 if DEBUG else 31536000)
SECURE_HSTS_INCLUDE_SUBDOMAINS = env.bool("SECURE_HSTS_INCLUDE_SUBDOMAINS", default=not DEBUG)
SECURE_HSTS_PRELOAD = env.bool("SECURE_HSTS_PRELOAD", default=not DEBUG)

SUPPORT_REQUIRES_GRANT = env.bool("SUPPORT_REQUIRES_GRANT", default=IS_PRODUCTION_LIKE_ENVIRONMENT)
AUDIT_LOG_RETENTION_DAYS = env("AUDIT_LOG_RETENTION_DAYS")

SENTRY_DSN = env("SENTRY_DSN", default="")
RELEASE = env("RELEASE", default="local")
SENTRY_TRACES_SAMPLE_RATE = env.float("SENTRY_TRACES_SAMPLE_RATE", default=0.05)

TELEGRAM_ENABLED = env.bool("TELEGRAM_ENABLED", default=False)
TELEGRAM_BASE_API_URL = env("TELEGRAM_BASE_API_URL", default="https://api.telegram.org")
TELEGRAM_WEBHOOK_SECRET = env("TELEGRAM_WEBHOOK_SECRET", default="")
WHATSAPP_ENABLED = env.bool("WHATSAPP_ENABLED", default=False)
WHATSAPP_GRAPH_API_VERSION = env("WHATSAPP_GRAPH_API_VERSION", default="v25.0")
WHATSAPP_GRAPH_BASE_URL = env("WHATSAPP_GRAPH_BASE_URL", default="https://graph.facebook.com")
WHATSAPP_META_TEST_RECIPIENT_ALIASES = env.json("WHATSAPP_META_TEST_RECIPIENT_ALIASES", default={})
OUTREACH_SERVICE_WHATSAPP_TEMPLATES = env.json("OUTREACH_SERVICE_WHATSAPP_TEMPLATES", default={})
WHATSAPP_VERIFY_TOKEN = env("WHATSAPP_VERIFY_TOKEN", default="")
WHATSAPP_APP_SECRET = env("WHATSAPP_APP_SECRET", default="")
META_APP_ID = env("META_APP_ID", default="")
META_APP_SECRET = env("META_APP_SECRET", default="")
WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID = env("WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID", default="")
WHATSAPP_EMBEDDED_SIGNUP_LOGIN_URL = env("WHATSAPP_EMBEDDED_SIGNUP_LOGIN_URL", default="https://www.facebook.com/dialog/oauth")
INSTAGRAM_ENABLED = env.bool("INSTAGRAM_ENABLED", default=False)
INSTAGRAM_GRAPH_API_VERSION = env("INSTAGRAM_GRAPH_API_VERSION", default="v25.0")
INSTAGRAM_GRAPH_BASE_URL = env("INSTAGRAM_GRAPH_BASE_URL", default="https://graph.facebook.com")
INSTAGRAM_VERIFY_TOKEN = env("INSTAGRAM_VERIFY_TOKEN", default="")
INSTAGRAM_APP_SECRET = env("INSTAGRAM_APP_SECRET", default=META_APP_SECRET)
KASPI_ENABLED = env.bool("KASPI_ENABLED", default=False)
KASPI_API_BASE_URL = env("KASPI_API_BASE_URL", default="https://kaspi.kz/shop/api/v2")
KASPI_REPRICING_ENABLED = env.bool("KASPI_REPRICING_ENABLED", default=False)
KASPI_REPRICING_WRITE_ENABLED = env.bool("KASPI_REPRICING_WRITE_ENABLED", default=False)
KASPI_REPRICING_SCHEDULE_ENABLED = env.bool("KASPI_REPRICING_SCHEDULE_ENABLED", default=False)
KASPI_REPRICING_INTERVAL_SECONDS = env.int("KASPI_REPRICING_INTERVAL_SECONDS", default=1800)
KASPI_REPRICING_APPLY_AUTOPILOT = env.bool("KASPI_REPRICING_APPLY_AUTOPILOT", default=False)
KASPI_PRICE_WRITE_PROVIDER = env("KASPI_PRICE_WRITE_PROVIDER", default="price_feed")
KASPI_PRICE_WRITE_API_URL = env("KASPI_PRICE_WRITE_API_URL", default="")
KASPI_PRICE_WRITE_API_KEY = env("KASPI_PRICE_WRITE_API_KEY", default="")
KASPI_COMPETITOR_MONITOR_PROVIDER = env("KASPI_COMPETITOR_MONITOR_PROVIDER", default="mock")
KASPI_COMPETITOR_MONITOR_API_URL = env("KASPI_COMPETITOR_MONITOR_API_URL", default="")
KASPI_COMPETITOR_MONITOR_API_KEY = env("KASPI_COMPETITOR_MONITOR_API_KEY", default="")
YCLOUD_ENABLED = env.bool("YCLOUD_ENABLED", default=False)
GOOGLE_CALENDAR_ENABLED = env.bool("GOOGLE_CALENDAR_ENABLED", default=False)
YCLOUD_API_KEY = env("YCLOUD_API_KEY", default="")
YCLOUD_WEBHOOK_SECRET = env("YCLOUD_WEBHOOK_SECRET", default="")
YCLOUD_VISIT_CONFIRMATION_TEMPLATES = env.json("YCLOUD_VISIT_CONFIRMATION_TEMPLATES", default={})
YCLOUD_MEDIA_VISION_MODEL = env("YCLOUD_MEDIA_VISION_MODEL", default="")

GOOGLE_RETENTION_ENABLED = env.bool("GOOGLE_RETENTION_ENABLED", default=False)

CELERY_BEAT_SCHEDULE = {
    "medical-reception-escalation": {"task": "medical.escalate_reception", "schedule": 30.0},
    "google-retention": {"task": "integrations.cleanup_google_data", "schedule": 300.0,
                         "options": {"queue": "integrations"}},
    "google-calendars": {"task": "integrations.process_google_calendars", "schedule": 60.0,
                         "options": {"queue": "integrations"}},
    "ycloud-events": {"task": "integrations.process_ycloud_events", "schedule": 30.0},
    "ycloud-media": {"task": "integrations.process_ycloud_media", "schedule": 15.0},
    "expired-auth-tokens": {
        "task": "accounts.flush_expired_tokens",
        "schedule": 86400.0,
        "options": {"queue": "default"},
    },
}
if MEDICAL_EGOV_PILOT_BUSINESS_ID > 0 and ENVIRONMENT in {"development", "local", "test"}:
    CELERY_BEAT_SCHEDULE["medical-egov-signatures"] = {"task": "medical.refresh_egov_signatures", "schedule": 10.0}
CELERY_BEAT_SCHEDULE.update(
    {
        "service-status-observations": {
            "task": "service.observe_status",
            "schedule": 60,
            "kwargs": {"limit": 100},
        },
        "inbound-message-batches": {
            "task": "bots.process_due_inbound_batches",
            "schedule": 1,
        },
        "file-antivirus-runtime": {
            "task": "files.scan_due_attachments",
            "schedule": 15,
            "kwargs": {"limit": 10},
        },
        "notification-delivery": {
            "task": "notifications.process_due_notifications",
            "schedule": NOTIFICATION_DELIVERY_INTERVAL_SECONDS,
            "kwargs": {"limit": NOTIFICATION_DELIVERY_BATCH_SIZE},
        },
        "automation-runtime": {
            "task": "automations.process_due_automation_runs",
            "schedule": AUTOMATION_RUNTIME_INTERVAL_SECONDS,
        },
        "automation-overdue-trigger": {
            "task": "automations.emit_task_overdue_runs",
            "schedule": 300,
        },
        "ai-job-runtime": {
            "task": "ai.process_due_jobs",
            "schedule": AI_JOB_INTERVAL_SECONDS,
        },
        "formy-inbox-summaries": {
            "task": "ai.deliver_formy_inbox_summaries",
            "schedule": 60.0,
        },
        "export-runtime": {
            "task": "exports.process_due_jobs",
            "schedule": 60,
            "kwargs": {"limit": 50},
        },
        "outbound-message-runtime": {
            "task": "bots.process_due_outbound_messages",
            "schedule": OUTBOUND_DELIVERY_INTERVAL_SECONDS,
            "kwargs": {"limit": OUTBOUND_DELIVERY_BATCH_SIZE},
        },
        "crm-command-idempotency-prune": {
            "task": "crm.prune_command_idempotency",
            "schedule": CRM_COMMAND_IDEMPOTENCY_PRUNE_INTERVAL_SECONDS,
            "kwargs": {"limit": 1000},
        },
        "routing-runtime": {
            "task": "routing.process_cycle",
            "schedule": ROUTING_RUNTIME_INTERVAL_SECONDS,
            "kwargs": {
                "routing_limit": ROUTING_RUNTIME_BATCH_SIZE,
                "sla_limit": ROUTING_SLA_BATCH_SIZE,
            },
        },
    }
)
if KASPI_REPRICING_SCHEDULE_ENABLED:
    CELERY_BEAT_SCHEDULE["kaspi-pricing-cycle"] = {
        "task": "pricing.run_kaspi_pricing_cycle",
        "schedule": KASPI_REPRICING_INTERVAL_SECONDS,
        "kwargs": {"apply_autopilot": KASPI_REPRICING_APPLY_AUTOPILOT},
    }
MOYSKLAD_ENABLED = env.bool("MOYSKLAD_ENABLED", default=False)
MOYSKLAD_API_BASE_URL = env("MOYSKLAD_API_BASE_URL", default="https://api.moysklad.ru/api/remap/1.2")
if MOYSKLAD_ENABLED:
    CELERY_BEAT_SCHEDULE["moysklad-pull"] = {
        "task": "integrations.schedule_moysklad_runs", "schedule": 30.0,
        "options": {"queue": "integrations"},
    }
WILDBERRIES_ENABLED = env.bool("WILDBERRIES_ENABLED", default=False)
WILDBERRIES_STATISTICS_API_BASE_URL = env("WILDBERRIES_STATISTICS_API_BASE_URL", default="https://statistics-api.wildberries.ru")
OZON_ENABLED = env.bool("OZON_ENABLED", default=False)
OZON_SELLER_API_BASE_URL = env("OZON_SELLER_API_BASE_URL", default="https://api-seller.ozon.ru")

OPENAI_API_KEY = env("OPENAI_API_KEY", default="")
OPENAI_BASE_URL = env("OPENAI_BASE_URL", default="https://api.openai.com/v1")
OPENAI_MODEL = env("OPENAI_MODEL", default="gpt-4.1-mini")
OPENAI_TEMPERATURE = env.float("OPENAI_TEMPERATURE", default=0.4)
OPENROUTER_API_KEY = env("OPENROUTER_API_KEY", default="")
OPENROUTER_BASE_URL = env("OPENROUTER_BASE_URL", default="https://openrouter.ai/api/v1")
OPENROUTER_SITE_URL = env("OPENROUTER_SITE_URL", default="")
OPENROUTER_APP_NAME = env("OPENROUTER_APP_NAME", default="PlatformaCRM")
OPENROUTER_MONTHLY_CAP_USD = env("OPENROUTER_MONTHLY_CAP_USD", default="")
OPENROUTER_RESERVE_BUDGET = env.bool("OPENROUTER_RESERVE_BUDGET", default=False)
OPENROUTER_TEXT_RESERVE_USD = env("OPENROUTER_TEXT_RESERVE_USD", default="")
OPENROUTER_AUDIO_RESERVE_USD = env("OPENROUTER_AUDIO_RESERVE_USD", default="")
OPENROUTER_REQUIRE_ZDR = env.bool("OPENROUTER_REQUIRE_ZDR", default=False)
VOICE_INPUT_ENABLED = env.bool("VOICE_INPUT_ENABLED", default=True)
VOICE_TRANSCRIPTION_PROVIDER = env("VOICE_TRANSCRIPTION_PROVIDER", default="openrouter")
VOICE_TRANSCRIPTION_MODEL = env("VOICE_TRANSCRIPTION_MODEL", default="elevenlabs/scribe-v2")
VOICE_HTTP_TIMEOUT_SECONDS = env.int("VOICE_HTTP_TIMEOUT_SECONDS", default=60)
SPEECHKIT_API_KEY = env("SPEECHKIT_API_KEY", default="")
SPEECHKIT_PRIVACY_CONFIRMED = env.bool("SPEECHKIT_PRIVACY_CONFIRMED", default=False)
FORMY_SPEECHKIT_TTS_API_KEY = env("FORMY_SPEECHKIT_TTS_API_KEY", default="")
FORMY_SPEECHKIT_TTS_ENABLED = env.bool("FORMY_SPEECHKIT_TTS_ENABLED", default=False)
FORMY_SPEECHKIT_TTS_PILOT_ENABLED = env.bool("FORMY_SPEECHKIT_TTS_PILOT_ENABLED", default=False)
FORMY_SPEECHKIT_TTS_BUSINESS_ID = env.int("FORMY_SPEECHKIT_TTS_BUSINESS_ID", default=0)
ELEVENLABS_API_KEY = env("ELEVENLABS_API_KEY", default="")
ELEVENLABS_SCRIBE_ENABLED = env.bool("ELEVENLABS_SCRIBE_ENABLED", default=False)
ELEVENLABS_SCRIBE_PRIVACY_CONFIRMED = env.bool("ELEVENLABS_SCRIBE_PRIVACY_CONFIRMED", default=False)
ELEVENLABS_SCRIBE_REALTIME_ENABLED = env.bool("ELEVENLABS_SCRIBE_REALTIME_ENABLED", default=False)
KIMI_API_KEY = env("KIMI_API_KEY", default="")
KIMI_BASE_URL = env("KIMI_BASE_URL", default="https://api.moonshot.ai/v1")

_AI_PROVIDER_DEFAULT = "mock"
if OPENROUTER_API_KEY:
    _AI_PROVIDER_DEFAULT = "openrouter"
elif OPENAI_API_KEY:
    _AI_PROVIDER_DEFAULT = "openai"

AI_ENABLED = env.bool("AI_ENABLED", default=True)
AI_PROVIDER = env("AI_PROVIDER", default=_AI_PROVIDER_DEFAULT).lower()
AI_MODEL = env("AI_MODEL", default="")
if not AI_MODEL:
    AI_MODEL = {
        "kimi": "kimi-k2.6",
        "openrouter": "openrouter/auto",
        "openai": OPENAI_MODEL,
    }.get(AI_PROVIDER, "mock-ai")
AI_FAST_MODEL = env("AI_FAST_MODEL", default=AI_MODEL)
# Only the customer dialogue may retry a malformed OpenRouter completion.
AI_INBOX_RECOVERY_MODEL = env("AI_INBOX_RECOVERY_MODEL", default="openai/gpt-4.1-mini").strip()
AI_SMART_MODEL = env("AI_SMART_MODEL", default=AI_MODEL)
AI_CHEAP_MODEL = env("AI_CHEAP_MODEL", default=AI_FAST_MODEL)
AI_DEFAULT_MODEL_TIER = env("AI_DEFAULT_MODEL_TIER", default="smart")
AI_PROMPT_MODEL_TIERS = env(
    "AI_PROMPT_MODEL_TIERS",
    default=json.dumps(
        {
            "crm_assistant": "smart",
            "lead_reply": "fast",
            "client_summary": "smart",
            "daily_summary": "smart",
            "notification_summary": "cheap",
        }
    ),
)
AI_TEMPERATURE = env.float("AI_TEMPERATURE", default=OPENAI_TEMPERATURE)
AI_HTTP_TIMEOUT_SECONDS = env.int("AI_HTTP_TIMEOUT_SECONDS", default=20)

AUTH_DEVICE_SESSIONS_ENABLED = env.bool("AUTH_DEVICE_SESSIONS_ENABLED", default=True)
AUTH_SESSION_IDLE_DAYS = env.int("AUTH_SESSION_IDLE_DAYS", default=7)
AUTH_SESSION_ABSOLUTE_DAYS = env.int("AUTH_SESSION_ABSOLUTE_DAYS", default=30)

EMAIL_BACKEND = env("EMAIL_BACKEND", default="django.core.mail.backends.smtp.EmailBackend")
FRONTEND_URL = env("FRONTEND_URL", default="")
ACCOUNT_RECOVERY_SUPPORT_EMAIL = env("ACCOUNT_RECOVERY_SUPPORT_EMAIL", default="")
EMAIL_HOST = env("EMAIL_HOST", default="")
EMAIL_PORT = env.int("EMAIL_PORT", default=587)
EMAIL_HOST_USER = env("EMAIL_HOST_USER", default="")
EMAIL_HOST_PASSWORD = env("EMAIL_HOST_PASSWORD", default="")
EMAIL_USE_TLS = env.bool("EMAIL_USE_TLS", default=True)
DEFAULT_FROM_EMAIL = env("DEFAULT_FROM_EMAIL", default="PlatformaCRM <no-reply@zani.local>")

_argv = __import__("sys").argv
if "test" in _argv or any("pytest" in arg for arg in _argv):
    OPENAI_API_KEY = ""
    OPENROUTER_API_KEY = ""
    KIMI_API_KEY = ""
    AI_PROVIDER = "mock"
    CELERY_BROKER_URL = "memory://"
    CELERY_RESULT_BACKEND = "cache+memory://"
    CELERY_TASK_ALWAYS_EAGER = True
    CELERY_TASK_STORE_EAGER_RESULT = False
    TELEGRAM_ENABLED = False
    WHATSAPP_ENABLED = False
    INSTAGRAM_ENABLED = False
    EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"

if SENTRY_DSN:
    import sentry_sdk
    from apps.core.observability import sentry_privacy_options

    sentry_sdk.init(
        dsn=SENTRY_DSN,
        environment=ENVIRONMENT,
        release=RELEASE,
        traces_sample_rate=SENTRY_TRACES_SAMPLE_RATE,
        **sentry_privacy_options(),
    )

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "json": {"()": "apps.core.logging.JsonLogFormatter"},
    },
    "filters": {
        "request_context": {"()": "apps.core.logging.RequestContextFilter"},
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "json",
            "filters": ["request_context"],
        },
    },
    "root": {
        "handlers": ["console"],
        "level": env("LOG_LEVEL"),
    },
    "loggers": {
        "django.server": {
            "handlers": ["console"],
            "level": env("LOG_LEVEL"),
            "propagate": False,
        },
    },
}


# ADMIN-05 foundation. Enable only with approved offer terms and a certified provider.
# Real payment processing, fiscalization and financial expiry enforcement are not deployed.
BILLING_COMMERCE_ENABLED = False
BILLING_CARD_ADAPTER = None
