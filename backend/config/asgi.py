"""
ASGI config for config project.

It exposes the ASGI callable as a module-level variable named ``application``.

For more information on this file, see
https://docs.djangoproject.com/en/5.2/howto/deployment/asgi/
"""

import os

from channels.auth import AuthMiddleware
from channels.routing import ProtocolTypeRouter, URLRouter
from channels.security.websocket import AllowedHostsOriginValidator
from channels.sessions import SessionMiddlewareStack
from django.core.asgi import get_asgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')

django_asgi_application = get_asgi_application()

from config.legacy_agent_sessions import LegacyAgentSessionWebsocketGuard  # noqa: E402
from config.maintenance_middleware import MaintenanceWebsocketGate  # noqa: E402
from config.routing import websocket_urlpatterns  # noqa: E402

application = ProtocolTypeRouter({
    'http': django_asgi_application,
    'websocket': MaintenanceWebsocketGate(
        AllowedHostsOriginValidator(
            # Channels' AuthMiddlewareStack, with the retired agent-login
            # sessions flushed before authentication (config/legacy_agent_sessions.py).
            SessionMiddlewareStack(
                LegacyAgentSessionWebsocketGuard(
                    AuthMiddleware(URLRouter(websocket_urlpatterns))
                )
            )
        )
    ),
})
