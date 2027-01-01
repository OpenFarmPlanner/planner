"""Public crop library endpoints."""


from collections.abc import Mapping
from hashlib import sha256
from json import dumps
from typing import Any

from django.db import transaction
from django.db.models import Count, F, Max, OuterRef, Prefetch, Q, Subquery
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import (
    OpenApiParameter,
    OpenApiResponse,
    extend_schema,
    extend_schema_view,
)
from rest_framework import permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.generics import get_object_or_404 as drf_get_object_or_404
from rest_framework.request import Request
from rest_framework.response import Response

from accounts.consent import has_accepted_current, record_acceptance
from accounts.demo_access import guest_demo_forbidden_response, is_active_guest_demo_user
from accounts.models import DocumentConsent
from config.languages import resolve_request_language
from config.responses import api_error_response
from crops import services as crop_services
from crops.permissions import is_public_library_moderator
from crops.services import (
    build_public_crop_search_query,
    filter_public_crops_by_search,
    find_exact_crop_match,
)
from farm.agent_api.permissions import (
    ApiTokenAccessPermission,
    get_request_api_token,
    is_ordinary_api_credential,
)
from farm.agent_api.schema_serializers import ApiErrorSerializer
from farm.common.compact import COMPACT_PARAMETER, is_compact_list_request
from farm.companion_notes import note_language
from farm.crops.moderation import (
    ContributionOriginMixin,
    base_version_required_response,
    describe_contribution_origin,
    library_contributions_disabled_for_request,
    prepared_change_token,
    requires_moderation_queue,
)
from farm.history.actors import ProjectHistoryActorMixin
from farm.history.import_operations import ImportOperationConflict, execute_import_request
from farm.history.project_restore import ensure_project_checkpoint
from farm.history.records import _current_actor_label
from farm.models import (
    Crop,
    CropLibraryUsageDay,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    PublicCropDiscussionComment,
    PublicCropReport,
)
from farm.project_context import get_active_project_optional, get_active_project_or_400
from farm.services import (
    change_packages,
    contribution_messages,
    moderation_suggestions,
    public_crop_proposal_bulk,
    public_crop_proposals,
    public_crop_sync_state,
)
from farm.services.crop_display import format_crop_label, resolve_crop_display_name
from farm.services.crop_library_usage import record_crop_library_outcome
from farm.services.crop_species_change_pointers import species_change_pointers
from farm.services.live_contributions import edit_public_crop_through_token
from farm.services.public_crop_import_selection import (
    import_public_crop_batch,
    import_public_crop_selection,
)
from farm.services.public_crop_trade_names import (
    TradeNameConflictError,
    TradeNameEditConflictError,
    TradeNameError,
    matched_trade_name,
    replace_trade_names,
    report_trade_name,
    resolve_public_crop_report,
    revert_trade_name_event,
    variety_search_query,
)
from farm.services.public_crops import (
    MAX_DB_BIGINT,
    CropLinkConflictError,
    LibraryPinnedFieldsError,
    PublicCropEditConflictError,
    PublicCropIdentityConflictError,
    PublicCropImportConfirmationRequiredError,
    PublicCropImportTargetError,
    PublicCropMultipleLinkedCropsError,
    PublicCropPermissionError,
    PublicCropRevisionNotFoundError,
    PublicCropSpeciesRelinkError,
    PublicCropStatusTransitionError,
    PublicCropSyncFieldsError,
    UnsupportedPublicCropFieldsError,
    classify_public_crop_import_candidates,
    hard_delete_public_crop,
    import_public_crop_into_project,
    is_public_crop_contributor,
    public_crop_import_candidates,
    queue_public_crop_version_restore,
    reinstate_removed_public_crop,
    relink_public_crop_species,
    remove_public_crop,
    replace_public_crop_translations,
    restore_public_crop_version,
    unavailable_entry_details,
    update_public_crop_directly,
)
from farm.services.public_discussions import delete_comment_by_author, remove_comment_by_moderation
from farm.services.public_pseudonyms import number_anonymous_authors, number_topic_authors

from ..serializers import (
    CropSerializer,
    PublicCropSerializer,
)
from ..serializers.public import (
    CompactPublicCropSerializer,
    PublicCropBatchImportSerializer,
    PublicCropChangePackageSerializer,
    PublicCropChangeProposalBulkApprovalSerializer,
    PublicCropChangeProposalSerializer,
    PublicCropDiscussionCommentSerializer,
    PublicCropDiscussionTopicSerializer,
    PublicCropImportPreviewSerializer,
    PublicCropImportRequestSerializer,
    PublicCropImportResultSerializer,
    PublicCropImportSelectionSerializer,
    PublicCropReportResolveSerializer,
    PublicCropReportSerializer,
    PublicCropRevertSerializer,
    PublicCropRevisionSerializer,
    PublicCropSpeciesRelinkRequestSerializer,
    PublicCropSpeciesRelinkSerializer,
    PublicCropTradeNameEventSerializer,
    PublicCropTradeNameReportCreateSerializer,
    PublicCropTradeNamesUpdateSerializer,
    PublicCropTranslationsUpdateSerializer,
    PublicCropUpdateSerializer,
)

_PUBLIC_CROP_UPDATE_SCHEMA = extend_schema(
    request=PublicCropUpdateSerializer,
    responses={
        200: OpenApiResponse(
            PublicCropSerializer,
            description='Applied live. Only for established session users, never for API tokens.',
        ),
        202: OpenApiResponse(
            PublicCropChangeProposalSerializer,
            description=(
                'Queued as a change proposal for moderation. Always the outcome for API tokens.'
            ),
        ),
        400: ApiErrorSerializer,
        409: ApiErrorSerializer,
        429: ApiErrorSerializer,
    },
)


_PUBLIC_CROP_LIST_SCHEMA = extend_schema(
    description=(
        'Published entries of the shared crop library, sorted by name. Drafts, withdrawn '
        'and removed entries are never listed.'
    ),
    parameters=[
        OpenApiParameter(
            'q', str,
            description='Search the name, variety and species names in every language.',
        ),
        OpenApiParameter(
            'name', str,
            description='Search the crop name and species names in every language.',
        ),
        OpenApiParameter(
            'variety', str,
            description='Search the original variety name and the trade names.',
        ),
        OpenApiParameter(
            'crop_species', int,
            description='Only entries of this crop species ID.',
        ),
        COMPACT_PARAMETER,
    ],
)

_PUBLIC_CROP_RETRIEVE_SCHEMA = extend_schema(
    description='One published library entry. Unpublished entries answer 404.',
)

_PUBLIC_CROP_IMPORT_PREVIEW_SCHEMA = extend_schema(
    description=(
        'Project crops that importing this entry would collide with: crops already linked '
        'to it and unlinked crops with a matching name. Read it to resolve a 409 from `import`.'
    ),
    responses={
        200: PublicCropImportPreviewSerializer,
        404: ApiErrorSerializer,
    },
)

_PUBLIC_CROP_IMPORT_SCHEMA = extend_schema(
    description=(
        'Import one published library entry into the bound project as a crop linked to the '
        'entry. The import never overwrites an existing project crop on its own: a matching '
        'crop answers 409 and `import-preview` lists it. The change is recorded in the '
        'project history.'
    ),
    request=PublicCropImportRequestSerializer,
    responses={
        200: OpenApiResponse(
            PublicCropImportResultSerializer,
            description='`operation` is `unchanged` or `updated` for an already linked crop.',
        ),
        201: OpenApiResponse(
            PublicCropImportResultSerializer, description='`operation` is `created`.',
        ),
        400: ApiErrorSerializer,
        404: ApiErrorSerializer,
        409: OpenApiResponse(
            ApiErrorSerializer,
            description=(
                'The entry cannot be imported as requested: `existing_crop_requires_link`, '
                '`duplicate_general_crop`, `import_requires_confirmation` (the '
                'linked crop has local changes), `multiple_linked_crops` (several project crops '
                'are linked and `target_crop_id` was omitted), '
                '`public_crop_import_project_changed`, `crop_species_pending` or a stale '
                '`base_version`.'
            ),
        ),
        429: ApiErrorSerializer,
    },
)


# The moderation queue view of contributions with an unhandled reply (#2753).
NEW_REPLIES_QUEUE = 'new_replies'

# Moderator actions on a proposal, whose entry may still be a draft.
_PROPOSAL_REVIEW_ACTIONS = frozenset({
    'change_proposal_review',
    'approve_change_proposal',
    'undo_approve_change_proposal',
    'reject_change_proposal',
    'undo_reject_change_proposal',
    'reopen_change_proposal',
    'merge_change_proposal',
})


def _optional_int(value: Any) -> int | None:
    """``value`` as an integer, or ``None`` when it is missing or not a whole number."""
    if isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


@extend_schema_view(
    list=_PUBLIC_CROP_LIST_SCHEMA,
    retrieve=_PUBLIC_CROP_RETRIEVE_SCHEMA,
    import_preview=_PUBLIC_CROP_IMPORT_PREVIEW_SCHEMA,
    import_to_project=_PUBLIC_CROP_IMPORT_SCHEMA,
    update=_PUBLIC_CROP_UPDATE_SCHEMA,
    partial_update=_PUBLIC_CROP_UPDATE_SCHEMA,
)
class PublicCropViewSet(ContributionOriginMixin, ProjectHistoryActorMixin, viewsets.ModelViewSet):
    """Public library for published crops with project import and direct edit actions.

    Candidate for extraction into a separate service consumed by OFP over an
    API (under discussion as of 2026-07). Public entries have their own history.
    Import actions also record the resulting changes in the destination project.
    """

    # Ordinary tokens and MCP connections read the published library
    # (`list`, `retrieve`) and import one entry into their bound project
    # (`import_to_project`, `import_preview`, #2693). Drafts, withdrawn and
    # removed entries stay invisible to them (see `get_queryset` and
    # `_unavailable_entry_response`). `update`/`partial_update` are limited by
    # `_library_editor_forbidden` to library moderators, whose token writes
    # `requires_moderation_queue()` (farm/crops/moderation.py) still routes into
    # the change-proposal queue. A token whose moderator owner opted it into
    # preparing library changes (#2931; a moderator's #2761 direct-edit token
    # too) also reads entry history and corrects the crop species, and collects
    # its edits and corrections as a package that a moderator confirms in the
    # app. Only a superuser's direct-edit token (#1650) applies them live.
    api_token_actions = {
        'list',
        'retrieve',
        'import_preview',
        'import_to_project',
        'update',
        'partial_update',
    }
    api_token_library_editor_actions = {'versions', 'relink_species'}
    history_actor_actions = frozenset({'import_to_project', 'import_selection', 'import_batch'})

    queryset = (
        PublicCrop.objects
        .filter(status=PublicCrop.STATUS_PUBLISHED)
        .filter(crop_services.visible_public_crop_species_query())
        .order_by('name', 'variety')
    )
    serializer_class = PublicCropSerializer
    # This view sets its own permission_classes (overriding the project
    # default), so ApiTokenAccessPermission must be listed explicitly here —
    # ApiTokenSurfaceMiddleware only gates at the class level (does this view
    # declare *any* api_token_actions), never per-action. Without this, once
    # api_token_actions is non-empty, every action (including list/retrieve,
    # not just the opted-in update/partial_update) would be reachable.
    permission_classes = [permissions.IsAuthenticated, ApiTokenAccessPermission]

    # Trade names are edited without prior moderation (docs/rfc-variety-
    # trade-names.md, D4); a per-user write ceiling is one of the
    # after-the-fact safeguards. Reads are never throttled here.
    _WRITE_THROTTLE_SCOPES = {
        'trade_names': 'public_crop_trade_name_write',
        'revert_trade_name': 'public_crop_trade_name_write',
        'report_trade_name': 'public_crop_report',
    }

    # Contributions to the library itself draw on the per-user library write
    # scope (#2376); moderation decisions and trade names do not.
    _LIBRARY_WRITE_ACTIONS = frozenset(
        {'update', 'partial_update', 'translations', 'change_proposals'},
    )

    def get_throttles(self):
        if self.request.method not in permissions.SAFE_METHODS:
            self.throttle_scope = self._WRITE_THROTTLE_SCOPES.get(self.action)
        return super().get_throttles()

    def is_library_write(self, request: Request) -> bool:
        if self.action == 'relink_species':
            return get_request_api_token(request) is not None
        return self.action in self._LIBRARY_WRITE_ACTIONS

    def get_permissions(self):
        if self.action in {'discussion_topics', 'topic_comments'} and self.request.method == 'GET':
            return [permissions.AllowAny()]
        return super().get_permissions()

    def get_queryset(self):
        """Published entries, searchable across every language.

        Free-text and name search span all species translations so a query in
        one language finds entries whose UI name is in another ("Tomato" finds
        "Tomate / Tomato"). Species translations and descriptions are
        prefetched because the serializer resolves a localized name and
        description for every row — without this, search would add one query
        per result.
        """
        status_param = (self.request.query_params.get('status') or '').strip()
        if (
            status_param == PublicCrop.STATUS_REMOVED
            and not is_ordinary_api_credential(self.request)
            and is_public_library_moderator(self.request.user)
        ):
            # Removed entries are hidden from every other list/detail call (the
            # class-level queryset filters to published-only) so a moderator
            # can find something to restore without exposing removed content
            # to everyone else.
            base_queryset = PublicCrop.objects.filter(
                status=PublicCrop.STATUS_REMOVED,
            ).order_by('name', 'variety')
        elif (
            self.action in _PROPOSAL_REVIEW_ACTIONS
            and is_public_library_moderator(self.request.user)
        ):
            # A pending KIND_NEW_PUBLISH proposal's public_crop is a
            # still-draft row (invisible on every other surface — the
            # class-level queryset filters to published-only). These actions
            # already require moderator privileges before reaching this
            # queryset, so it is safe to widen it to every status here.
            base_queryset = PublicCrop.objects.all().order_by('name', 'variety')
        else:
            base_queryset = super().get_queryset()
        queryset = (
            base_queryset
            .select_related('created_by__public_profile', 'crop_species')
            .prefetch_related('crop_species__translations', 'translations')
            .annotate(
                imported_crops_count=Count(
                    'imported_crops',
                    filter=Q(imported_crops__deleted_at__isnull=True),
                    distinct=True,
                ),
            )
        )
        if self.action in {'list', 'retrieve'}:
            # Only the serialized entries read `variety_display`/`trade_names`;
            # detail actions (discussions, versions, …) never need them.
            queryset = queryset.prefetch_related('trade_names')
        active_project = get_active_project_optional(self.request)
        if active_project is not None:
            queryset = queryset.prefetch_related(
                Prefetch(
                    'imported_crops',
                    queryset=Crop.objects.filter(
                        project=active_project, deleted_at__isnull=True,
                    )
                    .select_related('crop_species')
                    .prefetch_related('crop_species__translations')
                    .order_by('-id'),
                    to_attr='prefetched_project_crops',
                ),
            )
        query = (self.request.query_params.get('q') or '').strip()
        name = (self.request.query_params.get('name') or '').strip()
        variety = (self.request.query_params.get('variety') or '').strip()
        crop_species_param = (self.request.query_params.get('crop_species') or '').strip()

        if query:
            queryset = filter_public_crops_by_search(queryset, query, candidates=base_queryset)
        if name:
            queryset = queryset.filter(build_public_crop_search_query(name, include_variety=False)).distinct()
        if variety:
            # The original name is never translated; trade names are matched too.
            queryset = queryset.filter(variety_search_query(variety)).distinct()
        if crop_species_param:
            try:
                queryset = queryset.filter(crop_species_id=int(crop_species_param))
            except ValueError:
                queryset = queryset.none()
        return queryset

    def get_serializer_class(self):
        if self.action in {'update', 'partial_update'}:
            return PublicCropUpdateSerializer
        if is_compact_list_request(self.request, self.action):
            return CompactPublicCropSerializer
        return super().get_serializer_class()

    @staticmethod
    def _attach_species_provenance(public_crop: PublicCrop) -> None:
        from farm.services.public_crop_provenance import find_published_species_entry

        if (public_crop.variety or '').strip() and public_crop.crop_species_id:
            public_crop._species_entry_for_provenance = find_published_species_entry(public_crop)

    def retrieve(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        try:
            instance = self.get_object()
        except Http404:
            unavailable = self._unavailable_entry_response(request)
            if unavailable is not None:
                return unavailable
            raise
        self._attach_species_provenance(instance)
        return Response(self.get_serializer(instance).data)

    def _unavailable_entry_response(self, request: Request) -> Response | None:
        """Give the entry's contributor or a moderator structured 404 context.

        An entry a committed crop species change withdrew points every signed-in
        browser user to its successors (``replaced_by``, #2762): it was published
        until the change, and the pointer names only published species and
        entries. Everyone else — and requests for drafts or unknown ids — still
        receive the plain 404 so unpublished entries cannot be probed across
        users. The entry's name and removal reason are limited further
        (``unavailable_entry_details``) and never sent to a token.
        """
        pk = _optional_int(self.kwargs.get(self.lookup_url_kwarg or self.lookup_field))
        if pk is None or is_ordinary_api_credential(request):
            return None
        unpublished = (
            PublicCrop.objects
            .filter(pk=pk, status__in=(PublicCrop.STATUS_WITHDRAWN, PublicCrop.STATUS_REMOVED))
            .select_related('crop_species')
            .only(
                'id', 'status', 'removal_reason', 'status_changed_at', 'created_by_id',
                'source_project_crop_id', 'name', 'variety', 'original_language_code',
                'crop_species',
            )
            .first()
        )
        if unpublished is None:
            return None
        replaced_by = species_change_pointers(
            [unpublished], language_code=resolve_request_language(request),
        ).get(unpublished.pk)
        is_contributor = is_public_crop_contributor(public_crop=unpublished, user=request.user)
        is_moderator = self._is_moderator(request.user)
        if not is_contributor and not is_moderator and replaced_by is None:
            return None
        active_project = get_active_project_optional(request)
        is_browser_session = get_request_api_token(request) is None
        source_crop_id: int | None = None
        if is_contributor and unpublished.status == PublicCrop.STATUS_WITHDRAWN:
            if active_project is not None:
                crop_query = Q(source_public_crop_id=unpublished.id)
                if unpublished.source_project_crop_id is not None:
                    crop_query |= Q(pk=unpublished.source_project_crop_id)
                source_crop_id = (
                    Crop.objects
                    .filter(crop_query, project=active_project, deleted_at__isnull=True)
                    .order_by('-id')
                    .values_list('id', flat=True)
                    .first()
                )
        code = (
            'public_crop_withdrawn'
            if unpublished.status == PublicCrop.STATUS_WITHDRAWN
            else 'public_crop_removed'
        )
        return api_error_response(
            code=code,
            detail='This crop library entry is no longer published.',
            status_code=status.HTTP_404_NOT_FOUND,
            public_crop_id=unpublished.id,
            entry_status=unpublished.status,
            can_restore=is_moderator and not is_active_guest_demo_user(request.user),
            source_crop_id=source_crop_id,
            replaced_by=replaced_by,
            **unavailable_entry_details(
                public_crop=unpublished,
                is_moderator=is_browser_session and is_moderator,
                is_contributor=is_browser_session and is_contributor,
                language_code=resolve_request_language(request),
                region=getattr(active_project, 'region', ''),
            ),
        )

    def _get_public_crop_for_status_action(self) -> PublicCrop:
        """The entry a status action targets, if the caller may know it exists.

        Moderators see every entry and contributors their own. For anyone else
        an entry that is not publicly visible answers like a missing ID.
        """
        queryset = PublicCrop.objects.select_related('created_by')
        if not self._is_moderator(self.request.user):
            queryset = queryset.filter(
                Q(created_by_id=self.request.user.id)
                | Q(status=PublicCrop.STATUS_PUBLISHED)
                & crop_services.visible_public_crop_species_query(),
            )
        try:
            return drf_get_object_or_404(
                queryset, pk=self.kwargs.get(self.lookup_url_kwarg or self.lookup_field),
            )
        except Http404 as exc:
            raise Http404 from exc

    def _public_crop_response(self, public_crop: PublicCrop) -> Response:
        """The standard write-result response: the entry and nothing else."""
        return Response(self._serialize_public_crop(public_crop))

    def _serialize_public_crop(self, public_crop: PublicCrop) -> dict[str, Any]:
        """Serialize a write result with the list queryset's project-import prefetch.

        The write services return a freshly locked/refetched row, which carries
        none of `get_queryset()`'s prefetches. `project_import_status` reads
        `prefetched_project_crops`, so without this the response reports an
        already-imported entry as not imported at all, and the client state the
        library page's import/update button reads (label, icon and the
        `is_up_to_date` disable) is wiped until the next list reload.

        Split out from :meth:`_public_crop_response` so actions that answer
        with more than the entry itself keep that guarantee too.
        """
        active_project = get_active_project_optional(self.request)
        if active_project is not None:
            public_crop.prefetched_project_crops = list(
                Crop.objects
                .filter(
                    source_public_crop=public_crop,
                    project=active_project,
                    deleted_at__isnull=True,
                )
                .select_related('crop_species')
                .prefetch_related('crop_species__translations')
                .order_by('-id')
            )
        self._attach_species_provenance(public_crop)
        return PublicCropSerializer(public_crop, context=self.get_serializer_context()).data

    @staticmethod
    def _transition_error_response(error: Exception, response_status: int) -> Response:
        code = getattr(error, 'code', 'invalid_status_transition')
        extra: dict[str, Any] = {}
        protected_groups = getattr(error, 'protected_groups', None)
        if protected_groups is not None:
            extra['protected_groups'] = protected_groups
        return api_error_response(
            code=code, detail=str(error), status_code=response_status, **extra,
        )

    @staticmethod
    def _is_moderator(user: Any) -> bool:
        return is_public_library_moderator(user)

    @staticmethod
    def _guest_demo_write_forbidden(request: Request) -> Response | None:
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        return None

    @classmethod
    def _library_contribution_forbidden(cls, request: Request) -> Response | None:
        """Writes to library content; refused once a moderator disabled them (#2419).

        Reports and discussions are not contributions and stay available.
        """
        if (forbidden := cls._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        return library_contributions_disabled_for_request(request)

    @staticmethod
    def _crop_species_pending_forbidden(public_crop: PublicCrop) -> Response | None:
        """Block actions that treat an unreviewed species as settled reference data.

        Importing, updating and discussing an entry all imply its species is
        real; while the species is only `proposed`, the entry stays visible
        (its publisher needs it) but those actions wait for moderation. The UI
        disables the same three actions — this is the enforcement behind it.
        """
        species = public_crop.crop_species
        if species is None or not species.is_pending:
            return None
        return api_error_response(
            code='crop_species_pending',
            detail='The crop species of this entry is still awaiting moderation.',
            status_code=status.HTTP_409_CONFLICT,
        )

    @staticmethod
    def _edit_conflict_response(error: PublicCropEditConflictError) -> Response:
        return api_error_response(
            code=error.code,
            detail=str(error),
            status_code=status.HTTP_409_CONFLICT,
            current_version=error.current_version,
        )

    @staticmethod
    def _pending_queue_limit_response() -> Response:
        return api_error_response(
            code='pending_proposal_limit_exceeded',
            detail='Too many contributions are already awaiting moderation for this account.',
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
        )

    def _validated_change_proposal(
        self, public_crop: PublicCrop, data: Any,
    ) -> PublicCropChangeProposalSerializer:
        serializer = PublicCropChangeProposalSerializer(
            data=data, context={**self.get_serializer_context(), 'public_crop': public_crop},
        )
        serializer.is_valid(raise_exception=True)
        return serializer

    def _queue_edit_proposal(self, request: Request, public_crop: PublicCrop) -> Response:
        """Route an edit into the moderation queue instead of applying it live.

        Used when `requires_moderation_queue(request)` is true (a new-trust-level
        account or any API-token-authenticated request) — see
        docs/account-trust-levels.md. A token that prepares library changes
        (#2931) adds the edit to its package and must name ``base_version``.
        """
        from farm.services.public_crop_proposal_dedupe import (
            PendingProposalLimitExceededError,
            submit_edit_proposal,
        )

        if (forbidden := self._crop_species_pending_forbidden(public_crop)) is not None:
            return forbidden
        # A non-dict body (a bare JSON list, say) reaches this branch before
        # any serializer has validated it, so `.items()` would turn a 400 into
        # a 500.
        if not isinstance(request.data, Mapping):
            return api_error_response(
                code='invalid_payload',
                detail='A JSON object is required.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        proposed_data = {
            key: value for key, value in request.data.items()
            if key not in {'base_version', 'field_provenance', 'proposed_provenance'}
        }
        raw_prov = request.data.get('proposed_provenance') or request.data.get('field_provenance')
        from farm.services.public_crop_provenance import extract_contributor_provenance_from_raw

        queued_provenance = (
            extract_contributor_provenance_from_raw(raw_prov) if raw_prov is not None else {}
        )
        base_version = _optional_int(request.data.get('base_version'))
        package_token = prepared_change_token(request)
        if package_token is not None and base_version is None:
            return base_version_required_response()
        origin_api, origin_declared_agent = describe_contribution_origin(request)
        serializer = self._validated_change_proposal(
            public_crop, {
                'summary': (
                    f'Direct edit awaiting moderation ({len(proposed_data)} field(s) changed)'
                ),
                'proposed_data': proposed_data,
                'proposed_provenance': queued_provenance,
            },
        )
        base_revision = public_crop_proposals.proposal_base_revision(public_crop, base_version)
        if base_version not in (None, public_crop.version) and base_revision is None:
            return self._edit_conflict_response(PublicCropEditConflictError(
                'The public crop has changed since it was loaded.',
                current_version=public_crop.version,
            ))
        if package_token is not None:
            return self._prepare_edit(
                package_token, public_crop, serializer.validated_data,
                base_revision=base_revision, origin_declared_agent=origin_declared_agent,
            )
        token = get_request_api_token(request)
        try:
            result = submit_edit_proposal(
                public_crop=public_crop,
                user=request.user,
                data=serializer.validated_data['proposed_data'],
                summary=serializer.validated_data['summary'],
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                source_project=token.project if token is not None else None,
                base_revision=base_revision,
                proposed_provenance=serializer.validated_data.get('proposed_provenance'),
            )
        except PendingProposalLimitExceededError:
            return self._pending_queue_limit_response()
        return self._submission_response(result)

    @staticmethod
    def _submission_response(result: Any, package: Any = None) -> Response:
        """The queued proposal, or a no-op; a prepared change names its package (#2931)."""
        from farm.services.public_crop_proposal_dedupe import OUTCOME_NO_OP, OUTCOME_WITHDRAWN

        prepared = (
            {'prepared_change': change_packages.prepared_change_payload(package, result)}
            if package is not None else {}
        )
        if result.outcome == OUTCOME_NO_OP:
            return Response(
                {
                    'operation': 'no_op',
                    'proposal_outcome': OUTCOME_NO_OP,
                    'change_proposal': None,
                    **prepared,
                },
                status=status.HTTP_200_OK,
            )
        payload = PublicCropChangeProposalSerializer(result.proposal).data
        payload['proposal_outcome'] = result.outcome
        payload.update(prepared)
        response_status = (
            status.HTTP_200_OK if result.outcome == OUTCOME_WITHDRAWN else status.HTTP_202_ACCEPTED
        )
        return Response(payload, status=response_status)

    def _prepare_edit(
        self,
        token: Any,
        public_crop: PublicCrop,
        validated: Mapping[str, Any],
        *,
        base_revision: Any,
        origin_declared_agent: bool,
    ) -> Response:
        """Add an entry edit to the token's package instead of applying it (#2931).

        Protected, reviewed and curated values are queued too; each of them
        needs a moderator's decision of its own. Review and protection status
        stay in the app: only sources and scope are taken from the request.
        """
        from farm.services.public_crop_proposal_dedupe import PendingProposalLimitExceededError

        try:
            result, package = change_packages.submit_prepared_edit(
                public_crop=public_crop,
                token=token,
                data=validated['proposed_data'],
                summary=validated['summary'],
                base_revision=base_revision,
                origin_declared_agent=origin_declared_agent,
                proposed_provenance=validated.get('proposed_provenance'),
            )
        except PendingProposalLimitExceededError:
            return self._prepared_change_limit_response()
        return self._submission_response(result, package)

    @staticmethod
    def _prepared_change_limit_response() -> Response:
        limit = change_packages.prepared_change_limit()
        return api_error_response(
            code='prepared_change_limit_exceeded',
            detail=(
                f'At most {limit} prepared changes may wait for confirmation per account. '
                'Ask a moderator to confirm the package first.'
            ),
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            limit=limit,
        )

    @staticmethod
    def _library_editor_forbidden(request: Request) -> Response | None:
        """Only library moderators edit an entry's agronomic data directly (#2417).

        Everyone else contributes through their own project crop
        (`publish-public`, the push part of `public-sync`), which keeps the
        moderation and trust rules of those paths.
        """
        if is_public_library_moderator(request.user):
            return None
        return api_error_response(
            code='library_editor_moderator_required',
            detail=(
                'Only library moderators can edit library entries directly. '
                'Contribute values from your own crop with publish-public or public-sync instead.'
            ),
            status_code=status.HTTP_403_FORBIDDEN,
        )

    def update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._library_editor_forbidden(request)) is not None:
            return forbidden
        partial = kwargs.pop('partial', False)
        public_crop = self.get_object()
        if requires_moderation_queue(request):
            return self._queue_edit_proposal(request, public_crop)
        serializer = PublicCropUpdateSerializer(public_crop, data=request.data, partial=partial, context=self.get_serializer_context())
        serializer.is_valid(raise_exception=True)
        validated_data = dict(serializer.validated_data)
        base_version = validated_data.pop('base_version', None)
        provenance_updates = validated_data.pop('field_provenance', None)
        token = get_request_api_token(request)
        if base_version is None and token is not None:
            return base_version_required_response()
        try:
            if token is not None:
                updated = edit_public_crop_through_token(
                    public_crop=public_crop,
                    user=request.user,
                    data=validated_data,
                    base_version=base_version,
                    provenance_updates=provenance_updates,
                    origin_declared_agent=describe_contribution_origin(request)[1],
                    # Only a superuser's direct-edit token gets here (#1650, #2931).
                    may_write_protected=token.edits_library_directly(),
                )
            else:
                updated = update_public_crop_directly(
                    public_crop=public_crop,
                    user=request.user,
                    data=validated_data,
                    base_version=base_version,
                    provenance_updates=provenance_updates,
                )
        except PublicCropPermissionError as error:
            return self._transition_error_response(error, status.HTTP_403_FORBIDDEN)
        except PublicCropEditConflictError as error:
            return self._edit_conflict_response(error)
        except PublicCropIdentityConflictError as error:
            return api_error_response(
                code=error.code,
                detail=str(error),
                status_code=status.HTTP_409_CONFLICT,
                conflicting_public_crop_id=error.conflicting_public_crop.id,
            )
        except UnsupportedPublicCropFieldsError as error:
            return api_error_response(code=error.code, detail=error.detail, status_code=status.HTTP_400_BAD_REQUEST)
        return self._public_crop_response(updated)

    def partial_update(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        kwargs['partial'] = True
        return self.update(request, *args, **kwargs)

    def destroy(self, request: Request, *args: Any, **kwargs: Any) -> Response:
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        public_crop = self._get_public_crop_for_status_action()
        try:
            hard_delete_public_crop(public_crop=public_crop, user=request.user)
        except PublicCropPermissionError as error:
            return self._transition_error_response(error, status.HTTP_403_FORBIDDEN)
        except PublicCropStatusTransitionError as error:
            return self._transition_error_response(error, status.HTTP_409_CONFLICT)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['get'], url_path='match')
    def match(self, request):
        """Check whether this crop identity already exists in the library.

        Matching is language-independent: the supplied name is resolved to a
        species through every translation first, so looking up
        "Tomato + Moneymaker" finds an entry published as
        "Tomate + Moneymaker". Only if the name resolves to no species at all
        does this fall back to matching the stored name, for legacy entries.
        """
        crop = find_exact_crop_match(
            name=request.query_params.get('name'),
            variety=request.query_params.get('variety'),
        )
        if crop is None:
            return Response({'exists': False, 'crop': None})

        return Response({
            'exists': True,
            'crop': {
                'id': crop.id,
                'name': crop.name,
                'variety': crop.variety,
                'matched_trade_name': matched_trade_name(crop, request.query_params.get('variety')),
            },
        })

    @action(detail=True, methods=['get', 'put'], url_path='translations')
    def translations(self, request: Request, pk: int | None = None) -> Response:
        """Read or replace the per-language editorial text of one entry.

        GET always returns every language (editorial and moderation screens
        need them all, regardless of the caller's UI language). PUT accepts a
        ``{language_code: description}`` map and upserts it, so a single crop
        keeps one record with language sections instead of turning into two
        crops.
        """
        public_crop = self.get_object()
        if request.method == 'GET':
            return Response({
                'original_language_code': public_crop.original_language_code,
                'translations': public_crop.descriptions_by_language(),
                'crop_species_translations': (
                    public_crop.crop_species.translations_by_language()
                    if public_crop.crop_species is not None
                    else {}
                ),
            })

        if (forbidden := self._library_contribution_forbidden(request)) is not None:
            return forbidden
        serializer = PublicCropTranslationsUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            updated = replace_public_crop_translations(
                public_crop=public_crop,
                user=request.user,
                descriptions=serializer.validated_data['translations'],
            )
        except PublicCropPermissionError as error:
            return api_error_response(code=error.code, detail=error.message, status_code=status.HTTP_403_FORBIDDEN)
        except PublicCropStatusTransitionError as error:
            return self._transition_error_response(error, status.HTTP_400_BAD_REQUEST)
        return Response({
            'original_language_code': updated.original_language_code,
            'translations': updated.descriptions_by_language(),
        })

    @staticmethod
    def _trade_names_payload(public_crop: PublicCrop) -> dict[str, Any]:
        public_crop = PublicCrop.objects.prefetch_related('trade_names').get(pk=public_crop.pk)
        return {
            'variety': public_crop.variety,
            'trade_names': public_crop.trade_names_by_language(),
        }

    @staticmethod
    def _trade_name_error_response(error: TradeNameError) -> Response:
        if isinstance(error, TradeNameConflictError):
            return api_error_response(
                code=error.code,
                detail=error.detail,
                status_code=status.HTTP_409_CONFLICT,
                language_code=error.language_code,
                conflicting_public_crop_id=error.conflicting_public_crop.id,
            )
        if isinstance(error, TradeNameEditConflictError):
            return api_error_response(
                code=error.code,
                detail=error.detail,
                status_code=status.HTTP_409_CONFLICT,
                language_code=error.language_code,
                current_name=error.current_name,
            )
        response_status = (
            status.HTTP_404_NOT_FOUND
            if error.code in {'trade_name_event_not_found', 'trade_name_not_found'}
            else status.HTTP_400_BAD_REQUEST
        )
        return api_error_response(code=error.code, detail=error.detail, status_code=response_status)

    def _trade_name_write_forbidden(
        self, request: Request, public_crop: PublicCrop,
    ) -> Response | None:
        if (forbidden := self._library_contribution_forbidden(request)) is not None:
            return forbidden
        return self._crop_species_pending_forbidden(public_crop)

    @action(detail=True, methods=['get', 'put'], url_path='trade-names')
    def trade_names(self, request: Request, pk: int | None = None) -> Response:
        """Read or edit the variety's trade names, one per language.

        Any signed-in user may edit, live and without a moderation queue,
        whatever their trust level (docs/rfc-variety-trade-names.md, D4). PUT
        upserts the languages it names and leaves the others untouched; a
        blank or null value removes one. Every change lands in the history.
        """
        public_crop = self.get_object()
        if request.method == 'GET':
            return Response(self._trade_names_payload(public_crop))

        if (forbidden := self._trade_name_write_forbidden(request, public_crop)) is not None:
            return forbidden
        serializer = PublicCropTradeNamesUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            replace_trade_names(
                public_crop=public_crop,
                user=request.user,
                trade_names=serializer.validated_data['trade_names'],
                expected=serializer.validated_data.get('expected'),
            )
        except TradeNameError as error:
            return self._trade_name_error_response(error)
        return Response(self._trade_names_payload(public_crop))

    @action(detail=True, methods=['get'], url_path='trade-names/history')
    def trade_name_history(self, request: Request, pk: int | None = None) -> Response:
        public_crop = self.get_object()
        events = list(public_crop.trade_name_events.select_related('created_by__public_profile'))
        oldest_first = sorted(events, key=lambda event: (event.created_at, event.id))
        anonymous_numbers = number_anonymous_authors(event.created_by for event in oldest_first)
        serializer = PublicCropTradeNameEventSerializer(
            events, many=True, context={'anonymous_numbers': anonymous_numbers},
        )
        return Response(serializer.data)

    @action(
        detail=True,
        methods=['post'],
        url_path=r'trade-names/history/(?P<event_id>[0-9]+)/revert',
    )
    def revert_trade_name(
        self, request: Request, pk: int | None = None, event_id: str | None = None,
    ) -> Response:
        """Restore the value one history event replaced; any signed-in user may."""
        public_crop = self.get_object()
        if (forbidden := self._trade_name_write_forbidden(request, public_crop)) is not None:
            return forbidden
        try:
            revert_trade_name_event(
                public_crop=public_crop, event_id=int(event_id), user=request.user,
            )
        except TradeNameError as error:
            return self._trade_name_error_response(error)
        return Response(self._trade_names_payload(public_crop))

    @action(detail=True, methods=['post'], url_path='reports')
    def report_trade_name(self, request: Request, pk: int | None = None) -> Response:
        """Report one language's trade name to the library moderators."""
        public_crop = self.get_object()
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        serializer = PublicCropTradeNameReportCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            report, created = report_trade_name(
                public_crop=public_crop, user=request.user, **serializer.validated_data,
            )
        except TradeNameError as error:
            return self._trade_name_error_response(error)
        return Response(
            PublicCropReportSerializer(report).data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )

    def _moderator_required_response(self, request: Request) -> Response | None:
        if self._is_moderator(request.user):
            return None
        return api_error_response(
            code='moderator_required',
            detail='Moderator privileges are required.',
            status_code=status.HTTP_403_FORBIDDEN,
        )

    @action(detail=False, methods=['get'], url_path='reports')
    def reports(self, request: Request) -> Response:
        """Moderator queue of reports; ``?status=`` defaults to ``open``."""
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden
        report_status = (request.query_params.get('status') or PublicCropReport.STATUS_OPEN).strip()
        reports = (
            PublicCropReport.objects
            .filter(status=report_status)
            .select_related('public_crop', 'reported_by__public_profile')
            .prefetch_related('public_crop__trade_names')
            .order_by('created_at', 'id')
        )
        page = self.paginate_queryset(reports)
        if page is not None:
            return self.get_paginated_response(PublicCropReportSerializer(page, many=True).data)
        return Response(PublicCropReportSerializer(reports, many=True).data)

    @action(detail=False, methods=['post'], url_path=r'reports/(?P<report_id>[0-9]+)/resolve')
    def resolve_report(self, request: Request, report_id: str | None = None) -> Response:
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden
        report = get_object_or_404(
            PublicCropReport.objects.select_related('public_crop', 'reported_by__public_profile'),
            pk=report_id,
        )
        serializer = PublicCropReportResolveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            resolve_public_crop_report(
                report=report, user=request.user, **serializer.validated_data,
            )
        except TradeNameError as error:
            return self._trade_name_error_response(error)
        return Response(PublicCropReportSerializer(report).data)

    @action(detail=True, methods=['get'], url_path='import-preview')
    def import_preview(self, request, pk=None):
        public_crop = self.get_object()
        project = get_active_project_or_400(request)
        language = resolve_request_language(request)
        candidates = public_crop_import_candidates(public_crop=public_crop, project=project)
        match_types = classify_public_crop_import_candidates(
            public_crop=public_crop, candidates=candidates,
        )
        return Response({'candidates': [
            {
                'id': crop.pk,
                'name': crop.name,
                'crop_display_name': (
                    resolve_crop_display_name(crop, language, project.region)[0] or crop.name
                ),
                'variety': crop.variety,
                'source_public_crop': crop.source_public_crop_id,
                'species_match': bool(
                    public_crop.crop_species_id
                    and crop.crop_species_id == public_crop.crop_species_id,
                ),
                'match_type': match_types[crop.pk],
            }
            for crop in candidates
        ]})

    @staticmethod
    def _import_confirmation_error(request: Request) -> Response | None:
        expected_project = request.data.get('expected_project_id')
        if expected_project is not None and (
            type(expected_project) is not int or expected_project != request.active_project.pk
        ):
            return api_error_response(
                code='public_crop_import_project_changed',
                detail='The active project changed. Preview this import again.',
                status_code=status.HTTP_409_CONFLICT,
            )
        if type(request.data.get('link_to_library', True)) is not bool:
            return api_error_response(
                code='invalid_link_to_library', detail='link_to_library must be a boolean.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        return None

    @staticmethod
    def _parse_optional_import_int(
        value: object, *, code: str, detail: str, max_value: int | None = None,
    ) -> tuple[int | None, Response | None]:
        if value is None:
            return None, None
        valid = isinstance(value, int) and not isinstance(value, bool)
        if valid and max_value is not None:
            valid = 1 <= value <= max_value
        if not valid:
            return None, api_error_response(
                code=code, detail=detail, status_code=status.HTTP_400_BAD_REQUEST,
            )
        return value, None

    @classmethod
    def _parse_import_options(
        cls, request: Request,
    ) -> tuple[dict[str, Any] | None, Response | None]:
        field_lists: dict[str, list[str]] = {}
        for key in ('unpin_fields', 'pin_fields'):
            value = request.data.get(key, [])
            if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
                return None, api_error_response(
                    code=f'invalid_{key}',
                    detail=f'{key} must be a list of field names.',
                    status_code=status.HTTP_400_BAD_REQUEST,
                )
            field_lists[key] = value
        base_version, version_error = cls._parse_optional_import_int(
            request.data.get('base_version'),
            code='invalid_base_version',
            detail='base_version must be an integer.',
        )
        if version_error is not None:
            return None, version_error
        target_crop_id, target_error = cls._parse_optional_import_int(
            request.data.get('target_crop_id'),
            code='invalid_target_crop_id',
            detail='target_crop_id must be a positive integer.',
            max_value=MAX_DB_BIGINT,
        )
        if target_error is not None:
            return None, target_error
        return {
            'mode': request.data.get('mode') or 'auto',
            'establish_link': request.data.get('link_to_library', True),
            'unpin_fields': field_lists['unpin_fields'],
            'pin_fields': field_lists['pin_fields'],
            'base_version': base_version,
            'target_crop_id': target_crop_id,
        }, None

    def _import_error_response(
        self, public_crop: PublicCrop, error: Exception,
    ) -> Response:
        if isinstance(error, PublicCropEditConflictError):
            return self._edit_conflict_response(error)
        if isinstance(error, PublicCropImportTargetError):
            return api_error_response(
                code=error.code,
                detail=error.message,
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        if isinstance(error, LibraryPinnedFieldsError):
            return api_error_response(
                code=error.code,
                detail=error.message,
                status_code=status.HTTP_400_BAD_REQUEST,
                fields=error.fields,
            )
        if isinstance(error, PublicCropMultipleLinkedCropsError):
            return api_error_response(
                code=error.code,
                detail=error.message,
                status_code=status.HTTP_409_CONFLICT,
                linked_crop_ids=error.linked_crop_ids,
            )
        if isinstance(error, CropLinkConflictError):
            return api_error_response(code=error.code, detail=str(error), status_code=409)
        assert isinstance(error, PublicCropImportConfirmationRequiredError)
        existing = error.existing_crop
        language = resolve_request_language(self.request)
        active_project = getattr(self.request, 'active_project', None)
        region = getattr(active_project, 'region', '') if active_project is not None else ''
        return api_error_response(
            code=error.code,
            detail=str(error),
            status_code=status.HTTP_409_CONFLICT,
            can_import_as_new=bool(
                public_crop.variety_normalized or not public_crop.crop_species_id,
            ),
            existing_crop_id=existing.id,
            existing_crop_name=format_crop_label(existing, language, region) or None,
            variety_changed=(existing.variety or '') != (public_crop.variety or ''),
            existing_variety=existing.variety,
            public_variety=public_crop.variety,
        )

    @action(detail=True, methods=['post'], url_path='import')
    def import_to_project(self, request, pk=None):
        public_crop = self.get_object()
        if (blocked := self._crop_species_pending_forbidden(public_crop)) is not None:
            return blocked
        request.active_project = get_active_project_or_400(request)
        self.bind_project_history_actor(request.active_project)
        if (project_error := self._import_confirmation_error(request)) is not None:
            return project_error
        options, options_error = self._parse_import_options(request)
        if options_error is not None:
            return options_error
        assert options is not None
        try:
            ensure_project_checkpoint(request.active_project)
            imported, operation = import_public_crop_into_project(
                public_crop=public_crop,
                project=request.active_project,
                user=request.user,
                language_code=resolve_request_language(request),
                **options,
            )
        except (
            PublicCropEditConflictError,
            PublicCropImportTargetError,
            LibraryPinnedFieldsError,
            PublicCropMultipleLinkedCropsError,
            CropLinkConflictError,
            PublicCropImportConfirmationRequiredError,
        ) as error:
            return self._import_error_response(public_crop, error)
        serializer = CropSerializer(imported, context={'request': request})
        response_status = status.HTTP_201_CREATED if operation == 'created' else status.HTTP_200_OK
        return Response({'crop': serializer.data, 'operation': operation}, status=response_status)

    @staticmethod
    def _selection_sharing_error(request, data, sharing, has_consent):
        if not sharing:
            return None
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        if requires_moderation_queue(request):
            return api_error_response(
                code="public_library_direct_edit_required",
                detail="Direct contribution access is required.",
                status_code=403,
            )
        if not has_consent and not data["accepted_public_library_terms"]:
            return api_error_response(
                code="public_library_terms_required",
                detail="Accept contribution terms before sharing.",
                status_code=400,
            )
        return None

    def _selection_limit_error(self, request):
        raw_decisions = request.data.get("decisions") if isinstance(request.data, dict) else None
        if isinstance(raw_decisions, list) and len(raw_decisions) > 501:
            return api_error_response(
                code="public_crop_variety_import_limit",
                detail="Select at most 500 varieties per import.",
                status_code=400,
            )
        return None

    def _batch_limit_error(self, request):
        raw_groups = request.data.get('groups') if isinstance(request.data, dict) else None
        if not isinstance(raw_groups, list):
            return None
        total_decisions = sum(
            len(group['decisions'])
            for group in raw_groups
            if isinstance(group, dict) and isinstance(group.get('decisions'), list)
        )
        group_too_large = any(
            isinstance(group, dict)
            and isinstance(group.get('decisions'), list)
            and len(group['decisions']) > 501
            for group in raw_groups
        )
        if len(raw_groups) > 2000 or total_decisions > 2000 or group_too_large:
            return api_error_response(
                code='public_crop_batch_import_limit',
                detail='Choose up to 2000 library entries (at most 500 varieties per crop).',
                status_code=400,
            )
        return None

    def _parse_selection_import(self, request, project):
        if (limit_error := self._selection_limit_error(request)) is not None:
            return None, limit_error
        serializer = PublicCropImportSelectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if data["expected_project_id"] != project.pk:
            return None, api_error_response(
                code="public_crop_import_project_changed",
                detail="Preview the active project again.",
                status_code=409,
            )
        return data, None

    @action(detail=True, methods=["post"], url_path="import-selection")
    def import_selection(self, request, pk=None):
        parent = self.get_object()
        project = get_active_project_or_400(request)
        self.bind_project_history_actor(project)
        data, request_error = self._parse_selection_import(request, project)
        if request_error is not None:
            return request_error
        sharing = any(item["push_fields"] for item in data["decisions"])
        has_consent = has_accepted_current(request.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
        if (
            error := self._selection_sharing_error(request, data, sharing, has_consent)
        ) is not None:
            return error
        try:
            with transaction.atomic():
                ensure_project_checkpoint(project)
                entries = import_public_crop_selection(
                    parent=parent,
                    project=project,
                    decisions=data["decisions"],
                    user=request.user,
                    language=note_language({"request": request}),
                )
                if sharing and not has_consent:
                    record_acceptance(request.user, DocumentConsent.DOCUMENT_PUBLIC_LIBRARY)
                if len(entries) > 1 and any(entry['operation'] != 'unchanged' for entry in entries):
                    record_crop_library_outcome(
                        project.pk, CropLibraryUsageDay.Kind.SELECTION_IMPORT,
                    )
        except PublicCropEditConflictError as error:
            return self._edit_conflict_response(error)
        except (CropLinkConflictError, PublicCropImportConfirmationRequiredError) as error:
            return api_error_response(
                code=error.code, detail=getattr(error, "message", str(error)), status_code=409
            )
        except (LibraryPinnedFieldsError, PublicCropSyncFieldsError) as error:
            return api_error_response(
                code=error.code, detail=getattr(error, "message", str(error)), status_code=400
            )
        except PublicCropPermissionError as error:
            extra = (
                {'protected_groups': error.protected_groups}
                if getattr(error, 'protected_groups', None) is not None else {}
            )
            code = (
                error.code if getattr(error, 'protected_groups', None) is not None
                else "public_library_permission_denied"
            )
            return api_error_response(code=code, detail=str(error), status_code=403, **extra)
        except PublicCropIdentityConflictError as error:
            return api_error_response(code=error.code, detail=str(error), status_code=409)
        return Response({"entries": entries})

    @action(detail=False, methods=['post'], url_path='import-batch')
    def import_batch(self, request):
        project = get_active_project_or_400(request)
        self.bind_project_history_actor(project)
        if (limit_error := self._batch_limit_error(request)) is not None:
            return limit_error
        serializer = PublicCropBatchImportSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if data['expected_project_id'] != project.pk:
            return api_error_response(
                code='public_crop_import_project_changed',
                detail='Preview the active project again.', status_code=409,
            )
        language = note_language({'request': request})
        groups = data['groups']
        fingerprint = sha256(dumps([language, groups], sort_keys=True).encode()).hexdigest()
        try:
            summary = execute_import_request(
                project, request_id=data['request_id'], actor_id=request.user.pk,
                actor_label=_current_actor_label(request), phase=None,
                request_fingerprint=fingerprint,
                run=lambda: import_public_crop_batch(
                    project=project, groups=groups, user=request.user, language=language,
                ),
            )
        except ImportOperationConflict:
            return api_error_response(
                code='crop_import_operation_unavailable',
                detail='Inspect the saved crops before starting another import.', status_code=409,
            )
        return Response({'groups': summary['groups']})

    @action(detail=True, methods=['get', 'post'], url_path='discussion-topics')
    def discussion_topics(self, request: Request, pk: int | None = None) -> Response:
        public_crop = self.get_object()
        if request.method == 'GET':
            latest_comment_body = PublicCropDiscussionComment.objects.filter(
                topic=OuterRef('pk'),
                deleted_at__isnull=True,
            ).order_by('-created_at', '-pk').values('body')[:1]
            topics = public_crop.discussion_topics.select_related(
                'created_by__public_profile', 'revision'
            ).annotate(
                comment_count=Count('comments', filter=Q(comments__deleted_at__isnull=True)),
                last_activity_at=Max('comments__created_at', filter=Q(comments__deleted_at__isnull=True)),
                last_comment_preview=Subquery(latest_comment_body),
            ).filter(comment_count__gt=0).order_by('-last_activity_at', '-created_at', '-pk')
            serializer = PublicCropDiscussionTopicSerializer(topics, many=True, context={'request': request})
            return Response(serializer.data)

        topic_serializer = PublicCropDiscussionTopicSerializer(data=request.data)
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (blocked := self._crop_species_pending_forbidden(public_crop)) is not None:
            return blocked
        topic_serializer.is_valid(raise_exception=True)
        comment_serializer = PublicCropDiscussionCommentSerializer(data={'body': request.data.get('body', '')})
        comment_serializer.is_valid(raise_exception=True)
        revision = topic_serializer.validated_data.get('revision')
        if revision and revision.public_crop_id != public_crop.id:
            detail = 'The version does not belong to this public crop.'
            return api_error_response(
                code='revision_not_owned_by_public_crop',
                detail=detail,
                status_code=status.HTTP_400_BAD_REQUEST,
                revision=[detail],
            )
        with transaction.atomic():
            topic = topic_serializer.save(public_crop=public_crop, created_by=request.user)
            comment_serializer.save(topic=topic, created_by=request.user)
        latest_comment_body = PublicCropDiscussionComment.objects.filter(
            topic=OuterRef('pk'),
            deleted_at__isnull=True,
        ).order_by('-created_at', '-pk').values('body')[:1]
        topic = public_crop.discussion_topics.select_related('created_by__public_profile', 'revision').annotate(
            comment_count=Count('comments', filter=Q(comments__deleted_at__isnull=True)),
            last_activity_at=Max('comments__created_at', filter=Q(comments__deleted_at__isnull=True)),
            last_comment_preview=Subquery(latest_comment_body),
        ).get(pk=topic.pk)
        return Response(PublicCropDiscussionTopicSerializer(topic, context={'request': request}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['get', 'post'], url_path=r'discussion-topics/(?P<topic_id>[^/.]+)/comments')
    def topic_comments(self, request: Request, pk: int | None = None, topic_id: str | None = None) -> Response:
        public_crop = self.get_object()
        topic = get_object_or_404(
            public_crop.discussion_topics.select_related('created_by__public_profile'), pk=topic_id,
        )
        if request.method == 'GET':
            comments = list(topic.comments.select_related('created_by__public_profile').order_by('created_at', 'id'))
            root_comment_id = comments[0].id if comments else None
            visible_reply_exists = any(
                comment.deleted_at is None and comment.id != root_comment_id for comment in comments
            )
            return Response(PublicCropDiscussionCommentSerializer(
                comments,
                many=True,
                context={
                    'request': request,
                    'root_comment_id': root_comment_id,
                    'visible_reply_exists': visible_reply_exists,
                    'anonymous_numbers': number_topic_authors(topic, comments),
                },
            ).data)
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (blocked := self._crop_species_pending_forbidden(public_crop)) is not None:
            return blocked
        serializer = PublicCropDiscussionCommentSerializer(data=request.data, context={'request': request})
        serializer.is_valid(raise_exception=True)
        parent = serializer.validated_data.get('parent')
        if parent and parent.topic_id != topic.id:
            detail = 'The parent comment does not belong to this topic.'
            return api_error_response(
                code='parent_comment_not_owned_by_topic',
                detail=detail,
                status_code=status.HTTP_400_BAD_REQUEST,
                parent=[detail],
            )
        comment = serializer.save(topic=topic, created_by=request.user)
        return Response(PublicCropDiscussionCommentSerializer(comment, context={'request': request}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=['patch', 'delete'], url_path=r'discussion-comments/(?P<comment_id>[^/.]+)')
    def discussion_comment(self, request: Request, pk: int | None = None, comment_id: str | None = None) -> Response:
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        public_crop = self.get_object()
        comment = get_object_or_404(PublicCropDiscussionComment.objects.select_related('topic__created_by__public_profile'), pk=comment_id, topic__public_crop=public_crop)
        is_author = comment.created_by_id == request.user.id
        if request.method == 'DELETE' and not is_author and self._is_moderator(request.user):
            remove_comment_by_moderation(comment, request.user)
            return Response(status=status.HTTP_204_NO_CONTENT)
        if not is_author:
            return api_error_response(
                code='comment_owner_required',
                detail='You may only change your own comments.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        if request.method == 'DELETE':
            root_comment_id = comment.topic.comments.order_by('created_at', 'id').values_list('id', flat=True).first()
            if comment.id == root_comment_id:
                visible_reply_exists = comment.topic.comments.filter(deleted_at__isnull=True).exclude(pk=comment.id).exists()
                if visible_reply_exists:
                    return api_error_response(
                        code='visible_replies_exist',
                        detail='The opening post cannot be deleted while visible replies exist.',
                        status_code=status.HTTP_409_CONFLICT,
                    )
            delete_comment_by_author(comment)
            return Response(status=status.HTTP_204_NO_CONTENT)
        if comment.deleted_at:
            return api_error_response(
                code='deleted_comment_not_editable',
                detail='Deleted comments cannot be edited.',
                status_code=status.HTTP_409_CONFLICT,
            )
        serializer = PublicCropDiscussionCommentSerializer(comment, data=request.data, partial=True, context={'request': request})
        serializer.is_valid(raise_exception=True)
        serializer.save(edited_at=timezone.now())
        return Response(serializer.data)

    @action(detail=True, methods=['get'], url_path='versions')
    def versions(self, request: Request, pk: int | None = None) -> Response:
        public_crop = self.get_object()
        revisions = list(public_crop.revisions.select_related(
            'created_by__public_profile', 'prepared_by__public_profile',
        ))
        oldest_first = sorted(revisions, key=lambda revision: (revision.version, revision.id))
        serializer = PublicCropRevisionSerializer(
            revisions,
            many=True,
            context={
                'anonymous_numbers': number_anonymous_authors(
                    revision.created_by for revision in oldest_first
                ),
                # A token prefix links edits across entries, so only moderators see it
                # (#2761), together with who prepared a confirmed change (#2931).
                'show_api_token_prefix': (
                    any(revision.origin_api_token_prefix for revision in revisions)
                    and self._is_moderator(request.user)
                ),
            },
        )
        return Response(serializer.data)

    def _version_restore_error_response(self, error: Exception) -> Response:
        if isinstance(error, PublicCropPermissionError):
            return self._transition_error_response(error, status.HTTP_403_FORBIDDEN)
        if isinstance(error, PublicCropEditConflictError):
            return self._edit_conflict_response(error)
        if isinstance(error, PublicCropIdentityConflictError):
            return api_error_response(
                code=error.code, detail=str(error), status_code=status.HTTP_409_CONFLICT,
                conflicting_public_crop_id=error.conflicting_public_crop.id,
            )
        response_status = (
            status.HTTP_404_NOT_FOUND if isinstance(error, PublicCropRevisionNotFoundError)
            else status.HTTP_409_CONFLICT
        )
        return self._transition_error_response(error, response_status)

    @extend_schema(
        request=PublicCropRevertSerializer,
        responses={200: PublicCropSerializer, 202: PublicCropChangeProposalSerializer},
    )
    @action(detail=True, methods=['post'], url_path='revert')
    def revert(self, request: Request, pk: int | None = None) -> Response:
        from farm.services.public_crop_proposal_dedupe import PendingProposalLimitExceededError

        if (forbidden := self._library_contribution_forbidden(request)) is not None:
            return forbidden
        public_crop = self.get_object()
        serializer = PublicCropRevertSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        recovery = {
            'public_crop': public_crop,
            'user': request.user,
            'version': serializer.validated_data['version'],
            'base_version': serializer.validated_data.get('base_version'),
        }
        try:
            # Only moderators restore a version live; anyone else's restore
            # waits for review, whatever their trust level (#2417).
            if requires_moderation_queue(request) or not self._is_moderator(request.user):
                if (forbidden := self._crop_species_pending_forbidden(public_crop)) is not None:
                    return forbidden
                origin_api, origin_declared_agent = describe_contribution_origin(request)
                token = get_request_api_token(request)
                updated = queue_public_crop_version_restore(
                    **recovery,
                    origin_api=origin_api,
                    origin_declared_agent=origin_declared_agent,
                    source_project=token.project if token is not None else None,
                )
                if isinstance(updated, PublicCropChangeProposal):
                    return Response(
                        PublicCropChangeProposalSerializer(updated).data,
                        status=status.HTTP_202_ACCEPTED,
                    )
            else:
                updated = restore_public_crop_version(**recovery)
        except PendingProposalLimitExceededError:
            return self._pending_queue_limit_response()
        except (
            PublicCropPermissionError, PublicCropEditConflictError, PublicCropIdentityConflictError,
            PublicCropStatusTransitionError, PublicCropRevisionNotFoundError,
        ) as error:
            return self._version_restore_error_response(error)
        return self._public_crop_response(updated)

    @action(detail=False, methods=['get'], url_path='pending-change-proposals')
    def pending_change_proposals(self, request: Request) -> Response:
        """List pending (default), rejected or newly replied-to proposals across all entries.

        The per-entry `change-proposals` action above needs an entry id, which
        the moderation queue does not have — it is asking the opposite
        question ("what is waiting for me?"). Queried off the model rather
        than through `get_queryset()` on purpose: a pending `new_publish`
        proposal points at a still-`draft` entry (and a rejected one at a
        `removed` draft) that the class-level published-only queryset hides.
        """
        if not self._is_moderator(request.user):
            return api_error_response(
                code='moderator_required',
                detail='Moderator privileges are required.',
                status_code=status.HTTP_403_FORBIDDEN,
            )

        requested_status = (
            request.query_params.get('status') or PublicCropChangeProposal.STATUS_PENDING
        ).strip().lower()
        base_qs = PublicCropChangeProposal.objects.select_related(
            'public_crop__crop_species',
            'proposed_by__public_profile',
            'proposed_by__project_settings',
            'reviewed_by__public_profile',
        ).prefetch_related('public_crop__crop_species__translations')
        base_qs = contribution_messages.annotate_thread_summary(base_qs)
        decided_count = None
        if requested_status == PublicCropChangeProposal.STATUS_PENDING:
            proposals = base_qs.filter(
                status=PublicCropChangeProposal.STATUS_PENDING,
            ).order_by('created_at', 'id')
            # The session queue lists prepared changes in their package rows
            # (`change-packages`, #2931); every other reader keeps all of them.
            if request.query_params.get('without_packages') == '1':
                proposals = proposals.filter(package__isnull=True)
        elif requested_status == PublicCropChangeProposal.STATUS_REJECTED:
            proposals = base_qs.filter(
                status=PublicCropChangeProposal.STATUS_REJECTED,
            ).order_by(F('reviewed_at').desc(nulls_last=True), '-updated_at', '-id')
        elif requested_status == NEW_REPLIES_QUEUE:
            if request.auth is not None:
                # Message threads are a session-only surface; tokens and MCP
                # clients keep the pending and rejected views only.
                return api_error_response(
                    code='session_required',
                    detail='This view is only available in the web app.',
                    status_code=status.HTTP_403_FORBIDDEN,
                )
            # Contributions of any status whose latest message is an unhandled
            # reply (#2753). The badge adds the decided ones to the pending count.
            proposals = contribution_messages.new_replies_queryset(base_qs)
            decided_count = proposals.exclude(
                status=PublicCropChangeProposal.STATUS_PENDING,
            ).count()
        else:
            return api_error_response(
                code='invalid_status',
                detail='Status must be "pending", "rejected" or "new_replies".',
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        # The thread state, internal note count (#3166) and the AI suggestion
        # marker (#2751) are shown to session moderators only, never to a token.
        is_session = request.auth is None
        if is_session:
            from farm.services.contribution_notes import annotate_internal_note_count

            proposals = annotate_internal_note_count(proposals.select_related('ai_suggestion'))
        context = {
            'request': request,
            'include_message_state': is_session,
            'include_internal_note_count': is_session,
            'include_ai_suggestion': is_session,
        }
        page = self.paginate_queryset(proposals)
        if page is not None:
            response = self.get_paginated_response(
                PublicCropChangeProposalSerializer(page, many=True, context=context).data,
            )
            if decided_count is not None:
                response.data['decided_count'] = decided_count
            return response
        return Response(
            PublicCropChangeProposalSerializer(proposals, many=True, context=context).data,
        )

    @staticmethod
    def _session_moderator_required_response(request: Request) -> Response | None:
        """Change packages are decided in the app only: never by a token or MCP (#2931)."""
        if request.auth is not None or get_request_api_token(request) is not None:
            return api_error_response(
                code='session_required',
                detail='Change packages are confirmed in the web app only.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        return None

    @extend_schema(responses={200: OpenApiResponse(description='Packages of prepared changes.')})
    @action(detail=False, methods=['get'], url_path='change-packages')
    def change_packages(self, request: Request) -> Response:
        """Session moderators: the packages of prepared changes still waiting (#2931).

        Each package carries its pending changes, serialized like the rows of
        ``pending-change-proposals``, in one constant number of queries.
        """
        if (forbidden := self._session_moderator_required_response(request)) is not None:
            return forbidden
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden
        from farm.services.contribution_notes import annotate_internal_note_count

        pending = annotate_internal_note_count(contribution_messages.annotate_thread_summary(
            PublicCropChangeProposal.objects
            .filter(status=PublicCropChangeProposal.STATUS_PENDING)
            .select_related(
                'public_crop__crop_species',
                'proposed_by__public_profile',
                'proposed_by__project_settings',
                'reviewed_by__public_profile',
                'ai_suggestion',
            )
            .prefetch_related('public_crop__crop_species__translations')
            .order_by('created_at', 'id'),
        ))
        packages = change_packages.packages_with_pending_changes(pending)
        context = {
            'request': request,
            'include_message_state': True,
            'include_internal_note_count': True,
            'include_ai_suggestion': True,
        }
        return Response({
            'results': PublicCropChangePackageSerializer(packages, many=True, context=context).data,
        })

    @action(
        detail=False, methods=['post'], url_path=r'change-packages/(?P<package_id>\d+)/discard',
    )
    def discard_change_package(self, request: Request, package_id: str | None = None) -> Response:
        """The preparer withdraws the remaining changes of their package (#2931).

        Changes already confirmed or decided stay as they are.
        """
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._session_moderator_required_response(request)) is not None:
            return forbidden
        try:
            withdrawn = change_packages.discard_package(int(package_id or 0), request.user)
        except PublicCropChangePackage.DoesNotExist:
            return api_error_response(
                code='not_found',
                detail='No change package of yours has this id.',
                status_code=status.HTTP_404_NOT_FOUND,
            )
        return Response({'withdrawn': withdrawn})

    @staticmethod
    def _bulk_approval_limit_response() -> Response:
        limit = public_crop_proposal_bulk.BULK_APPROVAL_LIMIT
        return api_error_response(
            code='bulk_approval_limit_exceeded',
            detail=f'Select at most {limit} proposals at once.',
            status_code=status.HTTP_400_BAD_REQUEST,
            limit=limit,
        )

    @extend_schema(
        responses={200: OpenApiResponse(description='Review and bulk eligibility per proposal.')},
    )
    @action(detail=False, methods=['get'], url_path='pending-change-proposals/bulk-review')
    def bulk_review_change_proposals(self, request: Request) -> Response:
        """Moderator-only: the review of each selected proposal before a bulk approval (#2394).

        ``?ids=1,2,3`` names the selected proposals, at most
        ``BULK_APPROVAL_LIMIT``. Each result carries the field-group review,
        whether a bulk approval may take it (``eligible``) or why it stays in
        single review (``blocker``), and the selected general entry a variety
        waits for (``depends_on``). Nothing is written.
        """
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden
        raw_ids = [part.strip() for part in (request.query_params.get('ids') or '').split(',')]
        if not any(raw_ids) or not all(part.isascii() and part.isdigit() for part in raw_ids):
            return api_error_response(
                code='invalid_query_parameter',
                detail="Parameter 'ids' must be a comma-separated list of proposal ids.",
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        proposal_ids = list(dict.fromkeys(int(part) for part in raw_ids))
        from crops.permissions import is_moderator_browser_session

        try:
            previews = public_crop_proposal_bulk.preview_bulk_approval(
                proposal_ids,
                include_contributor_id=is_moderator_browser_session(request),
            )
        except public_crop_proposal_bulk.BulkApprovalLimitExceeded:
            return self._bulk_approval_limit_response()
        return Response({
            'limit': public_crop_proposal_bulk.BULK_APPROVAL_LIMIT,
            'results': [preview.as_dict() for preview in previews],
        })

    @extend_schema(
        request=PublicCropChangeProposalBulkApprovalSerializer,
        responses={
            200: OpenApiResponse(description='The outcome of each selected proposal.'),
            400: ApiErrorSerializer,
            403: ApiErrorSerializer,
        },
    )
    @action(detail=False, methods=['post'], url_path='pending-change-proposals/bulk-approve')
    def bulk_approve_change_proposals(self, request: Request) -> Response:
        """Moderator-only: approve several reviewed proposals, each as reviewed (#2394).

        Session moderators only: no API token reaches this action, a
        moderation-read token included. Every item names the entry version and
        proposal revision the moderator saw; each is approved in its own
        transaction through the single-approval service, or skipped with a
        reason when it changed, needs a decision of its own or is no longer
        pending. One item never undoes another.
        """
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden
        items = request.data.get('items') if isinstance(request.data, Mapping) else None
        if isinstance(items, list) and len(items) > public_crop_proposal_bulk.BULK_APPROVAL_LIMIT:
            return self._bulk_approval_limit_response()
        serializer = PublicCropChangeProposalBulkApprovalSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        proposal_ids = [item['proposal'] for item in serializer.validated_data['items']]
        if (package_id := serializer.validated_data.get('complete_package')) is not None:
            try:
                change_packages.check_package_batch(package_id, proposal_ids)
            except change_packages.PackageMismatchError:
                return api_error_response(
                    code='complete_package_mismatch',
                    detail='Every item must be a change of the package named in complete_package.',
                    status_code=status.HTTP_400_BAD_REQUEST,
                )
        outcomes = public_crop_proposal_bulk.bulk_approve_change_proposals(
            items=[
                public_crop_proposal_bulk.BulkApprovalItem(
                    proposal_id=item['proposal'],
                    expected_version=item['expected_version'],
                    expected_proposal_updated_at=item['expected_proposal_updated_at'],
                    expected_proposal_revision=item['expected_proposal_revision'],
                )
                for item in serializer.validated_data['items']
            ],
            user=request.user,
        )
        # A package closes only once none of its changes waits (#2931).
        change_packages.settle_packages(
            PublicCropChangeProposal.objects.filter(pk__in=proposal_ids)
            .exclude(package=None).values_list('package_id', flat=True),
            request.user,
        )
        return Response(public_crop_proposal_bulk.bulk_approval_result(outcomes))

    @action(detail=True, methods=['get', 'post'], url_path='change-proposals')
    def change_proposals(self, request: Request, pk: int | None = None) -> Response:
        from farm.services.public_crop_proposal_dedupe import (
            OUTCOME_CREATED,
            OUTCOME_NO_OP,
            PendingProposalLimitExceededError,
            submit_edit_proposal,
        )

        public_crop = self.get_object()
        if request.method == 'GET':
            proposals = public_crop.change_proposals.select_related('proposed_by__public_profile', 'reviewed_by__public_profile')
            # A proposal and the moderator's note on it are private to the
            # contributor and the moderators (#2422).
            if not self._is_moderator(request.user):
                proposals = proposals.filter(proposed_by=request.user)
            serializer = PublicCropChangeProposalSerializer(proposals, many=True)
            return Response(serializer.data)

        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._library_editor_forbidden(request)) is not None:
            return forbidden
        serializer = self._validated_change_proposal(public_crop, request.data)
        token = get_request_api_token(request)
        origin_api, origin_declared_agent = describe_contribution_origin(request)
        try:
            result = submit_edit_proposal(
                public_crop=public_crop,
                user=request.user,
                data=serializer.validated_data['proposed_data'],
                summary=serializer.validated_data['summary'],
                origin_api=origin_api,
                origin_declared_agent=origin_declared_agent,
                source_project=token.project if token is not None else None,
                proposed_provenance=serializer.validated_data.get('proposed_provenance'),
            )
        except PendingProposalLimitExceededError:
            return self._pending_queue_limit_response()
        if result.outcome == OUTCOME_NO_OP:
            return Response(
                {'operation': 'no_op', 'proposal_outcome': OUTCOME_NO_OP, 'change_proposal': None},
                status=status.HTTP_200_OK,
            )
        payload = PublicCropChangeProposalSerializer(result.proposal).data
        payload['proposal_outcome'] = result.outcome
        response_status = (
            status.HTTP_201_CREATED if result.outcome == OUTCOME_CREATED else status.HTTP_200_OK
        )
        return Response(payload, status=response_status)

    @staticmethod
    def _proposal_review_error_response(
        error: public_crop_proposals.ChangeProposalReviewError,
    ) -> Response:
        extra = dict(error.context)
        if error.review is not None:
            extra['review'] = error.review.as_dict()
        return api_error_response(
            code=error.code, detail=error.detail, status_code=error.status_code, **extra,
        )

    @extend_schema(
        responses={200: OpenApiResponse(description='Field-group review of the proposal.')},
    )
    @action(
        detail=True, methods=['get'],
        url_path=r'change-proposals/(?P<proposal_id>[^/.]+)/review',
    )
    def change_proposal_review(
        self, request: Request, pk: int | None = None, proposal_id: str | None = None,
    ) -> Response:
        """Compare a proposal with the entry it was submitted against and the entry now (#2414)."""
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden
        public_crop = self.get_object()
        proposal = get_object_or_404(
            public_crop.change_proposals.select_related(
                'public_crop', 'public_crop__crop_species', 'ai_suggestion',
            )
            .prefetch_related('public_crop__crop_species__translations'),
            pk=proposal_id,
        )
        from crops.permissions import is_moderator_browser_session

        review = public_crop_proposals.review_change_proposal(
            proposal,
            include_merge_candidates=True,
            include_contributor_id=is_moderator_browser_session(request),
            language_code=resolve_request_language(request),
        )
        data = review.as_dict()
        if request.auth is None:
            # The AI client's suggested decision and earlier declined values,
            # for the moderator's browser session only (#2751, #3360).
            data['ai_suggestion'] = moderation_suggestions.moderator_detail(proposal)
            data['earlier_declined_values'] = public_crop_sync_state.earlier_declined_for_review(
                proposal, review,
            )
        return Response(data)

    @extend_schema(exclude=True)
    @action(
        detail=False, methods=['get'],
        url_path='pending-change-proposals/ai-suggestion-evaluation',
    )
    def ai_suggestion_evaluation(self, request: Request) -> Response:
        """Session moderators: how decisions related to AI suggestions, last 90 days (#2751).

        Totals only, without names and without figures per moderator.
        """
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden
        if request.auth is not None:
            return api_error_response(
                code='session_required',
                detail='This view is only available in the web app.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        return Response(moderation_suggestions.evaluation_totals())

    @action(detail=True, methods=['post'], url_path=r'change-proposals/(?P<proposal_id>[^/.]+)/approve')
    def approve_change_proposal(self, request: Request, pk: int | None = None, proposal_id: str | None = None) -> Response:
        """Approve a proposal exactly as the moderator reviewed it.

        The body carries the entry version and proposal revision that were
        reviewed (``expected_version``, ``expected_proposal_updated_at``,
        optional ``expected_proposal_revision``) and, for a proposal without a
        recorded base, ``review_against_current``. ``group_decisions`` accepts
        or rejects each open field group with an optional note (#2415); without
        it the whole proposal is approved. ``group_provenance`` optionally sets
        review status, protection and sources for accepted groups (#2418).
        ``ai_suggestion_submitted_at`` names the AI suggestion shown in the
        review; only that one counts for the evaluation (#2751).
        """
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden

        public_crop = self.get_object()
        is_session = request.auth is None and get_request_api_token(request) is None
        try:
            proposal = public_crop_proposals.approve_change_proposal(
                public_crop=public_crop,
                proposal_id=proposal_id,
                user=request.user,
                review_note=request.data.get('review_note'),
                expected_version=_optional_int(request.data.get('expected_version')),
                expected_proposal_updated_at=request.data.get('expected_proposal_updated_at'),
                expected_proposal_revision=_optional_int(
                    request.data.get('expected_proposal_revision'),
                ),
                review_against_current=request.data.get('review_against_current') is True,
                group_decisions=request.data.get('group_decisions'),
                group_provenance=request.data.get('group_provenance'),
                ai_suggestion_submitted_at=request.data.get('ai_suggestion_submitted_at'),
                enable_undo=is_session,
            )
        except PublicCropChangeProposal.DoesNotExist:
            raise Http404('No PublicCropChangeProposal matches the given query.') from None
        except public_crop_proposals.ChangeProposalReviewError as error:
            return self._proposal_review_error_response(error)
        except (
            PublicCropPermissionError, PublicCropEditConflictError,
            PublicCropIdentityConflictError, PublicCropStatusTransitionError,
            PublicCropRevisionNotFoundError,
        ) as error:
            return self._version_restore_error_response(error)
        except (LibraryPinnedFieldsError, PublicCropSyncFieldsError) as error:
            detail = error.message if isinstance(error, LibraryPinnedFieldsError) else str(error)
            return api_error_response(
                code=error.code,
                detail=detail,
                status_code=status.HTTP_409_CONFLICT,
                fields=error.fields,
            )
        data = dict(PublicCropChangeProposalSerializer(proposal, context={'request': request}).data)
        if is_session and proposal.approval_undo_token and proposal.approval_undo_expires_at:
            data['approval_undo'] = {
                'token': proposal.approval_undo_token,
                'expires_at': proposal.approval_undo_expires_at.isoformat(),
                'window_seconds': public_crop_proposals.APPROVAL_UNDO_WINDOW_SECONDS,
            }
        return Response(data)

    @action(
        detail=True,
        methods=['post'],
        url_path=r'change-proposals/(?P<proposal_id>[^/.]+)/undo-approve',
    )
    def undo_approve_change_proposal(
        self, request: Request, pk: int | None = None, proposal_id: str | None = None,
    ) -> Response:
        """Undo an accidental single approval during its short undo window (#3164)."""
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden
        if request.auth is not None or get_request_api_token(request) is not None:
            return api_error_response(
                code='session_required',
                detail='An approval can only be undone in the web app.',
                status_code=status.HTTP_403_FORBIDDEN,
            )

        public_crop = self.get_object()
        try:
            proposal = public_crop_proposals.undo_approve_change_proposal(
                public_crop=public_crop,
                proposal_id=proposal_id,
                user=request.user,
                undo_token=request.data.get('undo_token'),
                expected_proposal_updated_at=request.data.get('expected_proposal_updated_at'),
                expected_proposal_revision=_optional_int(
                    request.data.get('expected_proposal_revision'),
                ),
            )
        except PublicCropChangeProposal.DoesNotExist:
            raise Http404('No PublicCropChangeProposal matches the given query.') from None
        except public_crop_proposals.ChangeProposalReviewError as error:
            return self._proposal_review_error_response(error)
        return Response(
            PublicCropChangeProposalSerializer(proposal, context={'request': request}).data,
        )

    @action(
        detail=True,
        methods=['post'],
        url_path=r'change-proposals/(?P<proposal_id>[^/.]+)/reject',
    )
    def reject_change_proposal(
        self, request: Request, pk: int | None = None, proposal_id: str | None = None,
    ) -> Response:
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if not self._is_moderator(request.user):
            return api_error_response(code='moderator_required', detail='Moderator privileges are required.', status_code=status.HTTP_403_FORBIDDEN)

        public_crop = self.get_object()
        try:
            proposal = public_crop_proposals.reject_change_proposal(
                public_crop=public_crop,
                proposal_id=proposal_id,
                user=request.user,
                review_note=request.data.get('review_note'),
                expected_version=_optional_int(request.data.get('expected_version')),
                expected_proposal_updated_at=request.data.get('expected_proposal_updated_at'),
                expected_proposal_revision=_optional_int(
                    request.data.get('expected_proposal_revision'),
                ),
                ai_suggestion_submitted_at=request.data.get('ai_suggestion_submitted_at'),
            )
        except PublicCropChangeProposal.DoesNotExist:
            raise Http404('No PublicCropChangeProposal matches the given query.') from None
        except public_crop_proposals.ChangeProposalReviewError as error:
            return self._proposal_review_error_response(error)
        data = dict(PublicCropChangeProposalSerializer(proposal, context={'request': request}).data)
        if proposal.rejection_undo_token and proposal.rejection_undo_expires_at:
            data['rejection_undo'] = {
                'token': proposal.rejection_undo_token,
                'expires_at': proposal.rejection_undo_expires_at.isoformat(),
                'window_seconds': public_crop_proposals.REJECTION_UNDO_WINDOW_SECONDS,
            }
        return Response(data)

    @action(
        detail=True,
        methods=['post'],
        url_path=r'change-proposals/(?P<proposal_id>[^/.]+)/undo-reject',
    )
    def undo_reject_change_proposal(
        self, request: Request, pk: int | None = None, proposal_id: str | None = None,
    ) -> Response:
        """Undo an accidental single rejection during its short undo window (#2380)."""
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden

        public_crop = self.get_object()
        try:
            proposal = public_crop_proposals.undo_reject_change_proposal(
                public_crop=public_crop,
                proposal_id=proposal_id,
                user=request.user,
                undo_token=request.data.get('undo_token'),
                expected_proposal_updated_at=request.data.get('expected_proposal_updated_at'),
                expected_proposal_revision=_optional_int(
                    request.data.get('expected_proposal_revision'),
                ),
            )
        except PublicCropChangeProposal.DoesNotExist:
            raise Http404('No PublicCropChangeProposal matches the given query.') from None
        except public_crop_proposals.ChangeProposalReviewError as error:
            return self._proposal_review_error_response(error)
        return Response(
            PublicCropChangeProposalSerializer(proposal, context={'request': request}).data,
        )

    @action(
        detail=True,
        methods=['post'],
        url_path=r'change-proposals/(?P<proposal_id>[^/.]+)/reopen',
    )
    def reopen_change_proposal(
        self, request: Request, pk: int | None = None, proposal_id: str | None = None,
    ) -> Response:
        """Moderator-only: reopen a rejected proposal back to pending (#2603)."""
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden

        public_crop = self.get_object()
        try:
            proposal = public_crop_proposals.reopen_rejected_change_proposal(
                public_crop=public_crop,
                proposal_id=proposal_id,
                user=request.user,
                expected_proposal_updated_at=request.data.get('expected_proposal_updated_at'),
                expected_proposal_revision=_optional_int(
                    request.data.get('expected_proposal_revision'),
                ),
            )
        except PublicCropChangeProposal.DoesNotExist:
            raise Http404('No PublicCropChangeProposal matches the given query.') from None
        except public_crop_proposals.ChangeProposalReviewError as error:
            return self._proposal_review_error_response(error)
        return Response(
            PublicCropChangeProposalSerializer(proposal, context={'request': request}).data,
        )

    @action(
        detail=True,
        methods=['post'],
        url_path=r'change-proposals/(?P<proposal_id>[^/.]+)/merge',
    )
    def merge_change_proposal(
        self, request: Request, pk: int | None = None, proposal_id: str | None = None,
    ) -> Response:
        """Moderator-only: merge a same-contributor duplicate proposal into this one (#2416)."""
        from farm.services.public_crop_proposal_dedupe import merge_pending_proposals

        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        if (forbidden := self._moderator_required_response(request)) is not None:
            return forbidden

        source_proposal_id = _optional_int(request.data.get('source_proposal_id'))
        if source_proposal_id is None:
            return api_error_response(
                code='source_proposal_required',
                detail='Send source_proposal_id to merge into this proposal.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        public_crop = self.get_object()
        try:
            proposal = merge_pending_proposals(
                public_crop=public_crop,
                target_proposal_id=proposal_id or '',
                source_proposal_id=source_proposal_id,
                user=request.user,
                expected_version=_optional_int(request.data.get('expected_version')),
                expected_proposal_updated_at=request.data.get('expected_proposal_updated_at'),
                expected_proposal_revision=_optional_int(
                    request.data.get('expected_proposal_revision'),
                ),
            )
        except PublicCropChangeProposal.DoesNotExist:
            raise Http404('No PublicCropChangeProposal matches the given query.') from None
        except public_crop_proposals.ChangeProposalReviewError as error:
            return self._proposal_review_error_response(error)
        return Response(
            PublicCropChangeProposalSerializer(proposal, context={'request': request}).data,
        )

    @action(detail=True, methods=['post'], url_path='remove')
    def remove(self, request, pk=None):
        """Remove an entry from the public library (contributor withdrawal or moderator removal)."""
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        public_crop = self._get_public_crop_for_status_action()
        try:
            updated = remove_public_crop(
                public_crop=public_crop,
                user=request.user,
                reason=(request.data.get('reason') or '').strip(),
            )
        except PublicCropPermissionError as error:
            return self._transition_error_response(error, status.HTTP_403_FORBIDDEN)
        except PublicCropStatusTransitionError as error:
            return self._transition_error_response(error, status.HTTP_400_BAD_REQUEST)
        return self._public_crop_response(updated)

    @action(detail=True, methods=['post'], url_path='relink-species')
    def relink_species(self, request: Request, pk: str | None = None) -> Response:
        """Moderator/admin: correct a published entry's species mapping or repair a stale name.

        Moderator-gated for browser sessions and reachable via a superuser's
        ``library_direct_edit`` API token (#1650, #2404). A moderator's token
        that prepares library changes (#2931) only adds the correction to its
        package for a moderator's confirmation in the app. The entry's ``name``
        is always derived from ``crop_species`` — never taken from free text —
        and calling this with the entry's current species repairs a stale
        stored name. ``variety`` may move alongside the species when the caller
        sends it (admin-gated). API tokens must pass ``base_version``.
        """
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        public_crop = self._get_public_crop_for_status_action()
        serializer = PublicCropSpeciesRelinkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        base_version = serializer.validated_data.get('base_version')
        if base_version is None and get_request_api_token(request) is not None:
            return base_version_required_response()
        if (package_token := prepared_change_token(request)) is not None:
            return self._prepare_species_correction(
                request, package_token, public_crop, serializer.validated_data,
            )
        try:
            result = relink_public_crop_species(
                public_crop=public_crop,
                user=request.user,
                crop_species=serializer.validated_data['crop_species'],
                note=serializer.validated_data.get('note', ''),
                variety=serializer.validated_data.get('variety'),
                base_version=base_version,
            )
        except PublicCropPermissionError as error:
            return self._transition_error_response(error, status.HTTP_403_FORBIDDEN)
        except PublicCropEditConflictError as error:
            return self._edit_conflict_response(error)
        except PublicCropStatusTransitionError as error:
            return self._transition_error_response(error, status.HTTP_400_BAD_REQUEST)
        except PublicCropSpeciesRelinkError as error:
            return self._transition_error_response(error, status.HTTP_400_BAD_REQUEST)
        except PublicCropIdentityConflictError as error:
            return api_error_response(
                code=error.code,
                detail=str(error),
                status_code=status.HTTP_409_CONFLICT,
                conflicting_public_crop_id=error.conflicting_public_crop.id,
            )
        return Response({
            'relink_status': result.status,
            'crop': self._serialize_public_crop(result.public_crop),
            'relink_request': (
                PublicCropSpeciesRelinkRequestSerializer(result.relink_request).data
                if result.relink_request is not None
                else None
            ),
        })

    def _prepare_species_correction(
        self,
        request: Request,
        token: Any,
        public_crop: PublicCrop,
        validated: Mapping[str, Any],
    ) -> Response:
        """Add a crop species correction to the token's package instead of applying it."""
        from farm.services.public_crop_proposal_dedupe import PendingProposalLimitExceededError

        try:
            result, package = change_packages.submit_prepared_species_correction(
                public_crop=public_crop,
                token=token,
                correction=change_packages.SpeciesCorrectionRequest(
                    crop_species=validated['crop_species'],
                    variety=validated.get('variety'),
                    note=validated.get('note', ''),
                    base_version=validated['base_version'],
                ),
                origin_declared_agent=describe_contribution_origin(request)[1],
            )
        except PendingProposalLimitExceededError:
            return self._prepared_change_limit_response()
        except PublicCropPermissionError as error:
            return self._transition_error_response(error, status.HTTP_403_FORBIDDEN)
        except PublicCropEditConflictError as error:
            return self._edit_conflict_response(error)
        except (PublicCropStatusTransitionError, PublicCropSpeciesRelinkError) as error:
            return self._transition_error_response(error, status.HTTP_400_BAD_REQUEST)
        except PublicCropIdentityConflictError as error:
            return api_error_response(
                code=error.code,
                detail=str(error),
                status_code=status.HTTP_409_CONFLICT,
                conflicting_public_crop_id=error.conflicting_public_crop.id,
            )
        return self._submission_response(result, package)

    @action(detail=True, methods=['post'], url_path='restore')
    def restore(self, request: Request, pk: str | None = None) -> Response:
        """Moderator-only: bring a removed (or withdrawn) entry back to published."""
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        public_crop = self._get_public_crop_for_status_action()
        try:
            updated = reinstate_removed_public_crop(public_crop=public_crop, user=request.user)
        except PublicCropPermissionError as error:
            return self._transition_error_response(error, status.HTTP_403_FORBIDDEN)
        except PublicCropStatusTransitionError as error:
            return self._transition_error_response(error, status.HTTP_400_BAD_REQUEST)
        return self._public_crop_response(updated)

    @action(detail=True, methods=['post'], url_path='hard-delete')
    def hard_delete(self, request, pk=None):
        if (forbidden := self._guest_demo_write_forbidden(request)) is not None:
            return forbidden
        public_crop = self._get_public_crop_for_status_action()
        try:
            hard_delete_public_crop(public_crop=public_crop, user=request.user)
        except PublicCropPermissionError as error:
            return self._transition_error_response(error, status.HTTP_403_FORBIDDEN)
        except PublicCropStatusTransitionError as error:
            return self._transition_error_response(error, status.HTTP_409_CONFLICT)
        return Response(status=status.HTTP_204_NO_CONTENT)
