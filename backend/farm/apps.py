from django.apps import AppConfig


class FarmConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'farm'

    def ready(self) -> None:
        from farm.realtime import signals  # noqa: F401
        from farm.services.notification_localization import (
            localize_crop_library_notification_contexts,
        )
        from notifications.services import register_notification_context_enricher

        register_notification_context_enricher(localize_crop_library_notification_contexts)
