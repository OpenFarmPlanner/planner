from rest_framework import permissions, serializers
from rest_framework.response import Response

from .account_hints import (
    AccountHintEventSerializer,
    record_account_hint_event,
    require_hint_account,
    serialize_account_hints,
)
from .legacy_hints import LegacyHintImportSerializer, import_legacy_hints
from .views import AccountAPIView


class AccountHintsView(AccountAPIView):
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        account = request.query_params.get('account')
        if account is not None:
            account_id = serializers.IntegerField(min_value=1).run_validation(account)
            require_hint_account(request.user, {'account': account_id})
        return Response(serialize_account_hints(getattr(request.user, 'project_settings', None)))

    def post(self, request):
        serializer = AccountHintEventSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(record_account_hint_event(request.user, serializer.validated_data))


class AccountLegacyHintImportView(AccountAPIView):
    """Remove with the rest of the temporary browser migration (#1888)."""

    permission_classes = [permissions.IsAuthenticated]

    def post(self, request):
        serializer = LegacyHintImportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(import_legacy_hints(request.user, serializer.validated_data))
