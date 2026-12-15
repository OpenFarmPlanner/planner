"""Domain-agnostic platform endpoints."""

from rest_framework import permissions
from rest_framework.response import Response
from rest_framework.views import APIView

from config import deploy_announcement
from config.version import get_version


class VersionView(APIView):
    """Return the current backend/API version."""

    permission_classes = [permissions.AllowAny]

    def get(self, request, *args, **kwargs):  # noqa: ANN001, ARG002
        return Response({'version': get_version()})


class DeployAnnouncementView(APIView):
    """Report an announced deploy, read-only (REST fallback of the WebSocket event).

    Public like the version: it carries only the seconds left and the running
    version. Only ``manage.py maintenance announce`` sets the state; nothing
    here writes.
    """

    permission_classes = [permissions.AllowAny]

    def get(self, request, *args, **kwargs):  # noqa: ANN001, ARG002
        response = Response(deploy_announcement.public_payload())
        response['Cache-Control'] = 'no-store'
        return response
