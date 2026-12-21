from rest_framework import permissions
from rest_framework.request import Request
from rest_framework.response import Response

from .views import AccountAPIView
from .whats_new import (
    WhatsNewAccountSerializer,
    WhatsNewClaimSerializer,
    WhatsNewEventSerializer,
    WhatsNewFeedQuerySerializer,
    claim_summary,
    record_whats_new_event,
    require_account,
    serialize_feed,
    serialize_status,
    stored_settings,
)


class WhatsNewStatusView(AccountAPIView):
    """Light read for the menu indicator; never writes."""

    permission_classes = [permissions.IsAuthenticated]

    def get(self, request: Request) -> Response:
        query = WhatsNewAccountSerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        require_account(request.user, query.validated_data['account'])
        return Response(serialize_status(request.user, stored_settings(request.user)))


class WhatsNewView(AccountAPIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request: Request) -> Response:
        query = WhatsNewFeedQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        require_account(request.user, query.validated_data['account'])
        return Response(serialize_feed(request.user, query.validated_data['language']))

    def post(self, request: Request) -> Response:
        serializer = WhatsNewEventSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(record_whats_new_event(request.user, serializer.validated_data))


class WhatsNewSummaryView(AccountAPIView):
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request: Request) -> Response:
        serializer = WhatsNewClaimSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(
            claim_summary(
                request.user,
                serializer.validated_data['account'],
                include_legal=serializer.validated_data['legal'],
                several_summaries=serializer.validated_data['summaries'],
            )
        )
