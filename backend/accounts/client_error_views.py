from __future__ import annotations

import json

from rest_framework import permissions, status
from rest_framework.authentication import SessionAuthentication
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from .operator_alerts import (
    RUNTIME_CATEGORIES,
    Incident,
    allow_browser_report,
    report_incident,
    reported_by_api,
)
from .registration_alerts import RegistrationFailure, report_registration_failure
from .serializers import TurnstileClientErrorSerializer
from .services import _validate_serializer_in_german
from .throttling import ClientErrorReportGlobalRateThrottle, ClientErrorReportIpRateThrottle


class TurnstileClientErrorView(APIView):
    """Receives Turnstile widget configuration errors detected in the browser."""

    permission_classes = [permissions.AllowAny]
    throttle_classes = [ClientErrorReportIpRateThrottle, ClientErrorReportGlobalRateThrottle]

    def post(self, request: Request) -> Response:
        serializer = TurnstileClientErrorSerializer(data=request.data)
        _validate_serializer_in_german(serializer)
        data = serializer.validated_data
        report_registration_failure(
            RegistrationFailure.TURNSTILE_CLIENT_CONFIG,
            request=request,
            details={
                'Widget error code': data['error_code'],
                'Page path': data['page_path'] or '-',
                'Hostname': data['hostname'] or '-',
                'Site key reported by the client': data['site_key'] or '(empty)',
            },
        )
        return Response(status=status.HTTP_204_NO_CONTENT)


class ApplicationIncidentView(APIView):
    """Same-origin JSON only, with session CSRF checks and bounded reads."""

    authentication_classes = [SessionAuthentication]
    permission_classes = [permissions.AllowAny]
    throttle_classes = []  # Atomic, bounded per-peer and global quotas below.

    def post(self, request: Request) -> Response:
        try:
            if not allow_browser_report(request._request):
                return Response(status=status.HTTP_429_TOO_MANY_REQUESTS)
        except Exception:  # noqa: BLE001 - any cache failure closes reporting without triggering a 500
            return Response(status=status.HTTP_204_NO_CONTENT)
        cross_site = request.headers.get('Sec-Fetch-Site') == 'cross-site'
        if request.content_type != 'application/json' or cross_site:
            return Response(status=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE)
        # Read at most one byte past the cap, even with no trusted Content-Length.
        raw = request._request.read(769)
        if len(raw) > 768:
            return Response(status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE)
        try:
            data = json.loads(raw)
        except (ValueError, RecursionError):
            return Response(status=status.HTTP_400_BAD_REQUEST)
        event = Incident.from_browser(data)
        if event is None:
            return Response(status=status.HTTP_400_BAD_REQUEST)
        if event.category not in RUNTIME_CATEGORIES and not request.user.is_authenticated:
            return Response(status=status.HTTP_403_FORBIDDEN)
        if not reported_by_api(event, request.user):
            report_incident(event)
        return Response(status=status.HTTP_204_NO_CONTENT)
