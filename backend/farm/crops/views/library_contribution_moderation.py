"""Moderator-only endpoints for risk-based crop-library contributions (#2419).

- the recent-live feed (filter, mark as seen, conflict-aware revert);
- simple contribution counts;
- reversible contributor trust with its audit trail;
- the emergency switch for ordinary direct publication.

Browser sessions of library moderators only. API tokens (including a
moderator's read-only moderation token, #2503) and MCP grants are refused, so
trust can never be granted, changed or used through a token.
"""

from __future__ import annotations

from datetime import date
from typing import Any

from django.contrib.auth import get_user_model
from django.db.models import Count, Q, QuerySet
from django.shortcuts import get_object_or_404
from rest_framework import permissions, status, viewsets
from rest_framework.exceptions import NotFound
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from accounts.models import (
    AccountTrustProfile,
    AccountTrustTransition,
    CropLibraryPublicationSwitchEvent,
)
from accounts.public_identity import get_public_user_label
from accounts.trust import (
    UNCHECKED,
    TrustChangeError,
    contributor_trust_enabled,
    current_trust_decisions,
    direct_publication_switch_state,
    resolve_trust_level,
    set_contributor_trust,
    set_direct_publication_enabled,
)
from config.responses import api_error_response
from crops.permissions import is_public_library_admin, is_public_library_moderator
from farm.agent_api.permissions import ApiTokenAccessPermission
from farm.crops.serializers.live_contributions import (
    ContributorTrustChangeSerializer,
    DirectPublicationSwitchChangeSerializer,
    LiveContributionMarkSeenSerializer,
    LiveContributionRevertSerializer,
    LiveContributionSerializer,
)
from farm.crops.views.moderation_queue import IsPublicLibraryModeratorPermission
from farm.models import PublicCropChangeProposal
from farm.services import live_contributions

User = get_user_model()



class ContributorTrustActivePermission(permissions.BasePermission):
    """Answer 404 until #2419 is activated (``CROP_LIBRARY_CONTRIBUTOR_TRUST_ENABLED``)."""

    def has_permission(self, request: Request, view: Any) -> bool:
        if not contributor_trust_enabled():
            raise NotFound(code='contributor_trust_inactive')
        return True


MODERATOR_SESSION_PERMISSIONS = [
    ContributorTrustActivePermission,
    permissions.IsAuthenticated,
    # No `api_token_*actions`: every token request is refused.
    ApiTokenAccessPermission,
    IsPublicLibraryModeratorPermission,
]
TRUST_HISTORY_LIMIT = 20
SWITCH_HISTORY_LIMIT = 10
LIVE_FEED_KIND_CHOICES = (
    PublicCropChangeProposal.KIND_EDIT, PublicCropChangeProposal.KIND_NEW_PUBLISH,
)


def _invalid_parameter(name: str, detail: str) -> Response:
    return api_error_response(
        code='invalid_query_parameter',
        detail=f"Parameter '{name}': {detail}",
        status_code=status.HTTP_400_BAD_REQUEST,
    )


def _parse_choice(
    raw: str | None, *, name: str, choices: tuple[str, ...], default: str | None,
) -> tuple[str | None, Response | None]:
    value = (raw or '').strip() or default
    if value is not None and value not in choices:
        return None, _invalid_parameter(name, f"must be one of: {', '.join(choices)}.")
    return value, None


def _parse_date(raw: str | None, *, name: str) -> tuple[date | None, Response | None]:
    if not raw:
        return None, None
    try:
        return date.fromisoformat(raw), None
    except ValueError:
        return None, _invalid_parameter(name, 'must be a date (YYYY-MM-DD).')


def _parse_feed_filters(request: Request) -> tuple[dict[str, Any] | None, Response | None]:
    params = request.query_params
    filters: dict[str, Any] = {}
    for name, key, choices, default in (
        ('status', 'status_filter', live_contributions.FEED_STATUS_CHOICES,
         PublicCropChangeProposal.STATUS_LIVE),
        ('seen', 'seen', live_contributions.FEED_SEEN_CHOICES, live_contributions.FEED_SEEN_ALL),
        ('kind', 'kind', LIVE_FEED_KIND_CHOICES, None),
    ):
        value, error = _parse_choice(params.get(name), name=name, choices=choices, default=default)
        if error is not None:
            return None, error
        filters[key] = value
    for name in ('since', 'until'):
        value, error = _parse_date(params.get(name), name=name)
        if error is not None:
            return None, error
        filters[name] = value
    if filters['since'] and filters['until'] and filters['since'] > filters['until']:
        return None, _invalid_parameter('since', "cannot be after 'until'.")
    filters['contributor'] = (params.get('contributor') or '').strip() or None
    filters['search'] = (params.get('search') or '').strip() or None
    filters['reported'] = params.get('reported') in {'1', 'true'}
    return filters, None


def _live_contribution_error_response(error: live_contributions.LiveContributionError) -> Response:
    status_code = (
        status.HTTP_400_BAD_REQUEST if error.code == 'review_state_required'
        else status.HTTP_409_CONFLICT
    )
    return api_error_response(
        code=error.code, detail=error.message, status_code=status_code, **error.details,
    )


def _trust_error_response(error: TrustChangeError) -> Response:
    conflict_codes = {
        'trust_level_changed', 'trust_decision_changed', 'publication_switch_changed',
    }
    return api_error_response(
        code=error.code,
        detail=error.message,
        status_code=(
            status.HTTP_409_CONFLICT if error.code in conflict_codes
            else status.HTTP_400_BAD_REQUEST
        ),
    )


class LiveContributionViewSet(viewsets.GenericViewSet):
    """The recent-live feed: contributions published without a moderator decision."""

    permission_classes = MODERATOR_SESSION_PERMISSIONS
    serializer_class = LiveContributionSerializer

    def get_queryset(self) -> QuerySet[PublicCropChangeProposal]:
        return live_contributions.live_feed_queryset()

    def list(self, request: Request) -> Response:
        filters, error = _parse_feed_filters(request)
        if error is not None:
            return error
        queryset = live_contributions.apply_live_feed_filters(self.get_queryset(), **filters)
        page = self.paginate_queryset(queryset)
        serializer = self.get_serializer(page, many=True)
        return self.get_paginated_response(serializer.data)

    def mark_seen(self, request: Request) -> Response:
        serializer = LiveContributionMarkSeenSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        updated = live_contributions.mark_live_contributions_seen(
            serializer.validated_data['ids'], request.user,
        )
        return Response({'updated': updated})

    def revert_preview(self, request: Request, pk: str | None = None) -> Response:
        contribution = get_object_or_404(self.get_queryset(), pk=pk)
        return Response(live_contributions.build_revert_preview(contribution).as_payload())

    def revert(self, request: Request, pk: str | None = None) -> Response:
        get_object_or_404(self.get_queryset(), pk=pk)
        serializer = LiveContributionRevertSerializer(data=request.data)
        if not serializer.is_valid():
            return api_error_response(
                code='review_state_required',
                detail='expected_version is required.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        try:
            preview = live_contributions.revert_live_contribution(
                contribution_id=int(pk),
                moderator=request.user,
                expected_version=serializer.validated_data['expected_version'],
            )
        except live_contributions.LiveContributionError as error:
            return _live_contribution_error_response(error)
        contribution = self.get_queryset().get(pk=pk)
        return Response({
            'contribution': LiveContributionSerializer(
                contribution, context=self.get_serializer_context(),
            ).data,
            'preview': preview.as_payload(),
        })


class ContributionStatsView(APIView):
    """Counts of queued, partial, accepted, rejected, reverted and conflict cases."""

    permission_classes = MODERATOR_SESSION_PERMISSIONS

    def get(self, request: Request) -> Response:
        return Response({
            **live_contributions.contribution_counts(),
            'unseen_live': live_contributions.moderation_summary_counts()['unseen_live'],
        })


def _actor_label(user: Any) -> str | None:
    return get_public_user_label(user) or None


def _transition_payload(transition: AccountTrustTransition) -> dict[str, Any]:
    return {
        'from_level': transition.from_level,
        'to_level': transition.to_level,
        'reason': transition.reason,
        'actor': {'display_name': _actor_label(transition.actor)} if transition.actor_id else None,
        'created_at': transition.created_at.isoformat(),
    }


def _can_change_trust(actor: Any, subject: Any) -> bool:
    """Moderators decide on contributors; only a library admin on another moderator."""
    if actor.pk == subject.pk:
        return False
    if is_public_library_moderator(subject) or subject.is_staff or subject.is_superuser:
        return is_public_library_admin(actor)
    return True


def _contribution_counts_for(subject: Any) -> dict[str, int]:
    rows = (
        PublicCropChangeProposal.objects.filter(proposed_by=subject)
        .order_by().values('status').annotate(total=Count('id'))
    )
    return {row['status']: int(row['total']) for row in rows}


def _trust_detail_payload(actor: Any, subject: Any) -> dict[str, Any]:
    transitions = (
        AccountTrustTransition.objects.filter(subject=subject)
        .select_related('actor__public_profile')[:TRUST_HISTORY_LIMIT]
    )
    return {
        'user_id': subject.pk,
        'display_name': get_public_user_label(subject) or None,
        'trust_level': resolve_trust_level(subject),
        'is_moderator': is_public_library_moderator(subject),
        'can_change': _can_change_trust(actor, subject),
        'contribution_counts': _contribution_counts_for(subject),
        'current_decision_id': (
            current_trust_decisions().filter(subject=subject)
            .order_by('-created_at', '-id').values_list('pk', flat=True).first()
        ),
        'transitions': [_transition_payload(transition) for transition in transitions],
    }


class ContributorTrustListView(APIView):
    """Accounts whose contributions a moderator routes differently from the default."""

    permission_classes = MODERATOR_SESSION_PERMISSIONS

    def get(self, request: Request) -> Response:
        profiles = (
            AccountTrustProfile.objects.exclude(trust_level=AccountTrustProfile.TRUST_NEW)
            .filter(user__is_active=True)
            .select_related('user__public_profile')
            .order_by('-updated_at', '-id')
        )
        level = (request.query_params.get('level') or '').strip()
        if level:
            if level not in {choice for choice, _label in AccountTrustProfile.TRUST_LEVEL_CHOICES}:
                return _invalid_parameter('level', 'unknown trust level.')
            profiles = profiles.filter(trust_level=level)
        search = (request.query_params.get('search') or '').strip()
        if search:
            profiles = profiles.filter(
                Q(user__public_profile__public_display_name__icontains=search),
            )
        paginator = self._paginator()
        page = paginator.paginate_queryset(profiles, request, view=self)
        return paginator.get_paginated_response([
            {
                'user_id': profile.user_id,
                'display_name': get_public_user_label(profile.user) or None,
                'trust_level': profile.trust_level,
                'updated_at': profile.updated_at.isoformat(),
            }
            for profile in page
        ])

    @staticmethod
    def _paginator() -> Any:
        from config.pagination import OpenFarmPlannerPageNumberPagination

        return OpenFarmPlannerPageNumberPagination()


class ContributorTrustDetailView(APIView):
    """One contributor's trust level, its history, and a moderator's decision on it."""

    permission_classes = MODERATOR_SESSION_PERMISSIONS

    def get(self, request: Request, user_id: int) -> Response:
        subject = get_object_or_404(User.objects.select_related('public_profile'), pk=user_id)
        return Response(_trust_detail_payload(request.user, subject))

    def post(self, request: Request, user_id: int) -> Response:
        subject = get_object_or_404(User.objects.select_related('public_profile'), pk=user_id)
        if not _can_change_trust(request.user, subject):
            return api_error_response(
                code='trust_change_forbidden',
                detail='You cannot change the trust level of this account.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        serializer = ContributorTrustChangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            set_contributor_trust(
                subject=subject,
                level=serializer.validated_data['level'],
                actor=request.user,
                reason=serializer.validated_data['reason'],
                expected_level=serializer.validated_data.get('expected_level'),
                expected_decision_id=serializer.validated_data.get(
                    'expected_decision_id', UNCHECKED,
                ),
            )
        except TrustChangeError as error:
            return _trust_error_response(error)
        return Response(_trust_detail_payload(request.user, subject))


def _switch_payload() -> dict[str, Any]:
    state = direct_publication_switch_state()
    history = (
        CropLibraryPublicationSwitchEvent.objects.select_related('actor__public_profile')
        .order_by('-created_at', '-id')[:SWITCH_HISTORY_LIMIT]
    )
    return {
        'direct_publication_enabled': state.enabled,
        'changed_at': state.changed_at.isoformat() if state.changed_at else None,
        'reason': state.reason,
        'history': [
            {
                'direct_publication_enabled': event.direct_publication_enabled,
                'reason': event.reason,
                'actor': {'display_name': _actor_label(event.actor)} if event.actor_id else None,
                'created_at': event.created_at.isoformat(),
            }
            for event in history
        ],
    }


class ContributionPolicyView(APIView):
    """The emergency switch that pauses ordinary direct publication for everyone."""

    permission_classes = MODERATOR_SESSION_PERMISSIONS

    def get(self, request: Request) -> Response:
        return Response(_switch_payload())

    def post(self, request: Request) -> Response:
        serializer = DirectPublicationSwitchChangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            set_direct_publication_enabled(
                enabled=serializer.validated_data['direct_publication_enabled'],
                actor=request.user,
                reason=serializer.validated_data['reason'],
                expected_enabled=serializer.validated_data.get('expected_enabled'),
            )
        except TrustChangeError as error:
            return _trust_error_response(error)
        return Response(_switch_payload())
