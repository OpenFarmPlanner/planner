from django.apps import AppConfig


class FarmConfig(AppConfig):
    default_auto_field = 'django.db.models.BigAutoField'
    name = 'farm'

    def ready(self) -> None:
        from farm.mcp import signals as mcp_signals  # noqa: F401
        from farm.realtime import signals  # noqa: F401
