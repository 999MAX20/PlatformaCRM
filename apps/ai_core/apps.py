from django.apps import AppConfig


class AiCoreConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.ai_core"
    personal_notification_source = "apps.ai_core.formy_notifications.FormyNotificationSource"
