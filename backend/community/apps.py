from django.apps import AppConfig


class CommunityConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'community'
    verbose_name = 'Community board'

    def ready(self) -> None:
        from community.notifications import resolve_topic_titles
        from notifications.services import register_notification_context_enricher

        register_notification_context_enricher(resolve_topic_titles)
