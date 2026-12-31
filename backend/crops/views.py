"""
Read-only crop library API. Intentionally requires authentication only
(`IsAuthenticated`, the same DRF default every other endpoint in this
project uses) and does no project scoping at all — a published crop
belongs to the library, not to any one project.

This mirrors `farm.crops.views.PublicCropViewSet` (which keeps serving
`/api/public-crops/` unchanged for the current frontend) rather than
replacing it, so this is purely additive: a new, forward-looking surface
at `/api/crop-library/` that can later be made genuinely public (e.g. by
swapping the permission class) without touching anything that already
works. See docs/crop-library-architecture.md.
"""
from collections.abc import Iterable, Mapping
from typing import Any

from django.db import transaction
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import mixins, permissions, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.request import Request
from rest_framework.response import Response

from accounts.demo_access import guest_demo_forbidden_response, is_active_guest_demo_user
from config.languages import REQUIRED_PUBLIC_CROP_SPECIES_LANGUAGE_CODES
from config.responses import api_error_response
from farm.agent_api.permissions import ApiTokenAccessPermission, client_declared_as_agent
from farm.services.crop_species_retirement import retired_species_ids, selectable_successor
from farm.services.public_crop_trade_names import matched_trade_name

from . import moderator_services, services
from .agent_api.permissions import (
    CropLibraryTokenAccessPermission,
    get_request_crop_library_token,
)
from .models import (
    CropSpecies,
    CropSpeciesRevision,
    PlantFamily,
    PlantFamilyTranslation,
    PublicLibraryModeratorInvitation,
    PublicLibraryModeratorRequest,
)
from .permissions import (
    has_public_library_moderator_role,
    is_moderator_browser_session,
    is_public_library_admin,
    is_public_library_moderator,
)
from .plant_family_serializers import PlantFamilySerializer, PlantFamilyTranslationsUpdateSerializer
from .serializers import (
    RETIRED_SPECIES_CONTEXT_KEY,
    CropSerializer,
    CropSpeciesRevisionSerializer,
    CropSpeciesSerializer,
    CropSpeciesTranslationSerializer,
    PublicLibraryModeratorInvitationSerializer,
    PublicLibraryModeratorInviteSerializer,
    PublicLibraryModeratorProfileSerializer,
    PublicLibraryModeratorRequestSerializer,
    PublicLibraryModeratorRoleEventSerializer,
    PublicLibraryModeratorSerializer,
    PublicLibraryModeratorTeamMemberSerializer,
    get_request_language,
    get_request_region,
)
from .shared_scientific_name import (
    review_shared_scientific_name,
    serialize_shared_scientific_name_review,
)
from .species_groups import (
    get_request_species_group_index,
    record_species_revision,
    species_snapshot,
)
from .species_similarity import labeled_species_terms


def _translation_payload_by_language(data) -> dict[str, dict]:
    serializer = CropSpeciesTranslationSerializer(data=data or [], many=True)
    serializer.is_valid(raise_exception=True)
    return {
        item['language_code']: item
        for item in serializer.validated_data
    }


class CropSpeciesViewSet(viewsets.ModelViewSet):
    """Official crop species list plus lightweight user proposals."""

    serializer_class = CropSpeciesSerializer
    # `ApiTokenAccessPermission` keeps project API tokens (`ofp_pat_…`) out:
    # this view declares no `api_token_actions`, so the settings-level
    # deny-by-default check applies here too even though `permission_classes`
    # is overridden (ApiTokenSurfaceMiddleware refuses them one layer up as
    # well). Only the crop-library token below has an allowlist.
    permission_classes = [
        permissions.IsAuthenticated, ApiTokenAccessPermission, CropLibraryTokenAccessPermission,
    ]
    # Deny-by-default allowlist for `CropLibraryApiToken` (see
    # crops.agent_api and docs/rfc-crop-taxonomy-admin-api.md). A token can
    # list/read, propose, and edit species — including synonyms and
    # regional names via the nested `translations` field — but `approve`,
    # `reject`, and `destroy` stay session/moderator-only by deliberate
    # decision, same as a token can never finish its own crop-library
    # moderation review.
    crop_library_token_actions = {'list', 'retrieve', 'create', 'update', 'partial_update'}

    def get_queryset(self):
        return self._without_retired(self._base_queryset())

    def _base_queryset(self):
        queryset = CropSpecies.objects.select_related(
            'proposed_by__public_profile',
            'reviewed_by__public_profile',
        # Every serialized row renders the full `translations` list and
        # resolves `display_name`/`display_language_code` through
        # `localized_name`; without the prefetch that is three queries per
        # species on a page that holds up to PAGE_SIZE of them.
        ).prefetch_related('translations').order_by('name')
        params = self.request.query_params
        if params.get('is_species_group') in {'1', 'true', 'True'}:
            return queryset.filter(
                status=CropSpecies.STATUS_PUBLISHED, is_species_group=True,
            )
        include_proposed = params.get('include_proposed') in {'1', 'true', 'True'}
        status_filter = (params.get('status') or '').strip()
        can_review = is_public_library_moderator(self.request.user)
        if not can_review:
            queryset = services.public_species_mapping_targets(queryset)
        elif status_filter:
            queryset = queryset.filter(status=status_filter)
        elif not include_proposed:
            queryset = queryset.filter(status=CropSpecies.STATUS_PUBLISHED)
        if params.get('exclude_species_groups') in {'1', 'true', 'True'}:
            queryset = queryset.filter(is_species_group=False)
        return queryset

    def _retired_species_ids(self) -> set[int]:
        """Species a committed merge or swap retired, loaded once per request (#2762)."""
        cached = getattr(self, '_retired_species_ids_cache', None)
        if cached is None:
            cached = retired_species_ids()
            self._retired_species_ids_cache = cached
        return cached

    def _without_retired(self, queryset):
        """Lists and searches never offer a retired species as a new choice.

        Only a library moderator may ask for them with ``include_retired`` (the
        moderation page's species list, where they stay editable). Retrieve,
        update and the moderation actions still find a retired species, so
        existing references keep showing it.
        """
        if self.action != 'list':
            return queryset
        include_retired = self.request.query_params.get('include_retired') in {'1', 'true', 'True'}
        if include_retired and is_public_library_moderator(self.request.user):
            return queryset
        retired = self._retired_species_ids()
        return queryset.exclude(pk__in=sorted(retired)) if retired else queryset

    def get_serializer_context(self) -> dict[str, Any]:
        context = super().get_serializer_context()
        if getattr(self, 'action', None) == 'list':
            context[RETIRED_SPECIES_CONTEXT_KEY] = self._retired_species_ids()
        return context

    def list(self, request, *args, **kwargs):
        query = (request.query_params.get('q') or '').strip()[
            :services.MAX_SPECIES_SEARCH_QUERY_LENGTH
        ]
        if not query:
            return super().list(request, *args, **kwargs)
        # Typo-tolerant ranked search (exact > prefix > similarity) replaces
        # the default list/pagination path here rather than pre-filtering
        # `get_queryset` with a plain substring match — a substring filter
        # would exclude the very typos this search exists to tolerate before
        # similarity ranking ever sees them. See
        # `services.search_crop_species` / docs/crop-library-architecture.md.
        try:
            requested_limit = int(
                request.query_params.get('page_size') or services.SPECIES_SEARCH_RESULT_LIMIT
            )
        except ValueError:
            requested_limit = services.SPECIES_SEARCH_RESULT_LIMIT
        limit = max(1, min(requested_limit, services.SPECIES_SEARCH_RESULT_LIMIT))
        context = self.get_serializer_context()
        hits = services.search_crop_species(
            query,
            queryset=self.get_queryset(),
            limit=limit,
            language_code=get_request_language(context),
            region=get_request_region(context),
        )
        context['search_matches'] = {hit.species.pk: hit for hit in hits}
        serializer = self.get_serializer_class()(
            [hit.species for hit in hits], many=True, context=context,
        )
        return Response(
            {'count': len(hits), 'next': None, 'previous': None, 'results': serializer.data},
        )

    def create(self, request, *args, **kwargs):
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        is_moderator = is_public_library_moderator(request.user)
        if not is_moderator and (
            bool(str(request.data.get('eppo_code') or '').strip())
            or bool(str(request.data.get('eppo_source_url') or '').strip())
        ):
            return self._moderator_required_response()
        if (retired := self._retired_name_response(request.data.get('name'))) is not None:
            return retired
        revivable = self._revivable_rejected_species(request.data.get('name'))
        serializer = (
            self.get_serializer(revivable, data=request.data)
            if revivable is not None
            else self.get_serializer(data=request.data)
        )
        serializer.is_valid(raise_exception=True)
        save_kwargs = {
            'status': CropSpecies.STATUS_PROPOSED,
            'proposed_by': request.user,
            'is_species_group': False,
        }
        if revivable is not None:
            save_kwargs.update(
                reviewed_by=None,
                reviewed_at=None,
                review_note='',
                rejection_undo_token=None,
                rejection_undo_expires_at=None,
                rejection_undo_snapshot={},
            )
            if not is_moderator:
                save_kwargs.update(eppo_code='', eppo_source_url='')
        species = serializer.save(**save_kwargs)
        services.notify_moderators_of_species_proposal(species)
        response_status = status.HTTP_200_OK if revivable is not None else status.HTTP_201_CREATED
        return Response(self.get_serializer(species).data, status=response_status)

    def _retired_name_response(self, raw_name: object) -> Response | None:
        """Name the successor when a proposal repeats the name of a retired species (#2762).

        A merge or swap leaves the old name on its input, so proposing it again
        would only say that the species already exists, while no picker offers
        it any more. Only a name whose every match is retired and leads to one
        selectable species gets this answer; anything else keeps the ordinary
        validation.
        """
        from farm.utils import normalize_text

        trimmed = ' '.join(raw_name.split()) if isinstance(raw_name, str) else ''
        normalized = normalize_text(trimmed) if trimmed else ''
        if not normalized:
            return None
        clashes = list(services.species_with_name(normalized))
        clash_ids = {species.pk for species in clashes}
        if not clash_ids or clash_ids - retired_species_ids(clash_ids):
            return None
        successor = next(
            (found for found in map(selectable_successor, clashes) if found is not None), None,
        )
        if successor is None:
            return None
        context = self.get_serializer_context()
        display_name = successor.localized_name(
            get_request_language(context), get_request_region(context),
        )[0]
        return api_error_response(
            code='crop_species_name_retired',
            detail=(
                f'This crop species was merged into or replaced by "{display_name}"; '
                'choose that one instead.'
            ),
            status_code=status.HTTP_400_BAD_REQUEST,
            successor={'id': successor.pk, 'name': successor.name, 'display_name': display_name},
        )

    @staticmethod
    def _revivable_rejected_species(raw_name: object) -> CropSpecies | None:
        """A rejected species whose name exactly matches a fresh proposal.

        ``CropSpecies.name_normalized`` is unique, so once a proposal is
        rejected, proposing the identical name again could otherwise never
        succeed — the row is never deleted, so a new one always collides
        with it, and `CropSpeciesSerializer.validate_name` reports the same
        generic "already exists or has already been proposed" either way.
        Rejecting a proposal was never meant to permanently claim the name,
        so this revives that row (reset to `proposed`, review cleared)
        instead of creating a second one that cannot exist.

        Only an exact match on the species' own canonical name revives it —
        a name that merely aliases a *different* rejected species through a
        translation or synonym is a more ambiguous case (which rejected row
        would it even revive?) and keeps raising the normal validation error.
        """
        from farm.utils import normalize_text

        trimmed = ' '.join(raw_name.split()) if isinstance(raw_name, str) else ''
        normalized = normalize_text(trimmed) if trimmed else ''
        if not normalized:
            return None
        return CropSpecies.objects.filter(
            name_normalized=normalized, status=CropSpecies.STATUS_REJECTED,
        ).first()

    @staticmethod
    def _invalid_body_response(request: Request) -> Response | None:
        """400 for a request body that is not a JSON object (e.g. an array)."""
        if isinstance(request.data, Mapping):
            return None
        return api_error_response(
            code='invalid_request_body',
            detail='The request body must be a JSON object.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    @staticmethod
    def _check_unflag_via_update(
        request: Request, instance: CropSpecies, validated_data: Mapping[str, Any],
    ) -> Response | None:
        """Block unsetting ``is_species_group`` on plain PATCH/PUT.

        Checked against the serializer's validated value, not the raw body, so
        every spelling DRF's ``BooleanField`` accepts as false (``0``, ``'no'``,
        ``'off'``, ``'f'`` ...) is caught. Removing the flag must go through
        the unflag preview and confirm action, which splits dependent relations.
        """
        if not instance.is_species_group or validated_data.get('is_species_group') is not False:
            return None
        if get_request_crop_library_token(request) is not None:
            return api_error_response(
                code='species_group_unflag_web_only',
                detail='Removing the species group flag is only available in the web UI.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        return api_error_response(
            code='species_group_unflag_requires_action',
            detail='Use the unflag preview and confirm action to remove the species group flag.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    def perform_update(self, serializer) -> None:
        origin_api = get_request_crop_library_token(self.request) is not None
        before = species_snapshot(serializer.instance)
        has_translations = 'translations' in serializer.validated_data
        with transaction.atomic():
            species = serializer.save()
            if (
                species.rejection_undo_token is not None
                or species.rejection_undo_expires_at is not None
                or species.rejection_undo_snapshot
            ):
                species.rejection_undo_token = None
                species.rejection_undo_expires_at = None
                species.rejection_undo_snapshot = {}
                species.save(update_fields=[
                    'rejection_undo_token',
                    'rejection_undo_expires_at',
                    'rejection_undo_snapshot',
                ])
            after = species_snapshot(species)
            changes = {
                key: {'before': before[key], 'after': after[key]}
                for key in ('name', 'scientific_name', 'eppo_code', 'eppo_source_url',
                            'family', 'is_species_group')
                if before[key] != after[key]
            }
            if has_translations:
                changes['translations'] = True
            if changes:
                action = (
                    CropSpeciesRevision.ACTION_GROUP_FLAGGED
                    if not before['is_species_group'] and after['is_species_group']
                    else CropSpeciesRevision.ACTION_UPDATED
                )
                record_species_revision(
                    species,
                    actor=self.request.user,
                    action=action,
                    changes=changes,
                    origin_api=origin_api,
                )
            services.sync_public_crop_names_for_species(
                species,
                user=self.request.user,
                origin_api=origin_api,
                origin_declared_agent=client_declared_as_agent(self.request),
            )

    def update(self, request, *args, **kwargs):
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        body_error = self._invalid_body_response(request)
        if body_error is not None:
            return body_error
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)
        unflag_error = self._check_unflag_via_update(
            request, instance, serializer.validated_data,
        )
        if unflag_error is not None:
            return unflag_error
        translations = serializer.validated_data.get('translations')
        if translations:
            conflicts = services.find_duplicate_species_translations(instance, translations)
            if conflicts:
                context = self.get_serializer_context()
                request_language = get_request_language(context)
                request_region = get_request_region(context)
                return api_error_response(
                    code='duplicate_species_translation',
                    detail=(
                        'Another published crop species already uses this common name '
                        'in this language.'
                    ),
                    status_code=status.HTTP_409_CONFLICT,
                    conflicts=[
                        {
                            'language_code': conflict.language_code,
                            'common_name': conflict.common_name,
                            'species_id': conflict.species.id,
                            'species_name': conflict.species.name,
                            'species_display_name': conflict.species.localized_name(
                                request_language, request_region,
                            )[0],
                        }
                        for conflict in conflicts
                    ],
                )
        shared_name_error = self._shared_scientific_name_conflict_on_update(
            instance, serializer.validated_data, request.data,
        )
        if shared_name_error is not None:
            return shared_name_error
        self.perform_update(serializer)
        if getattr(instance, '_prefetched_objects_cache', None):
            instance._prefetched_objects_cache = {}
        return Response(serializer.data)

    def _shared_scientific_name_conflict_on_update(
        self, instance: CropSpecies, validated_data: Mapping[str, Any], data: Any,
    ) -> Response | None:
        """Applies the approval's shared-name rule to a changed Latin name when editing."""
        new_name = validated_data.get('scientific_name')
        if (
            instance.status != CropSpecies.STATUS_PUBLISHED
            or new_name is None
            or ' '.join(new_name.split()).casefold()
            == ' '.join(instance.scientific_name.split()).casefold()
        ):
            return None
        stored = {
            translation.language_code: {
                'common_name': translation.common_name,
                'synonyms': translation.synonyms,
                'regional_names': translation.regional_names,
            }
            for translation in instance.translations.all()
        }
        for item in validated_data.get('translations') or []:
            code = item['language_code']
            stored[code] = {**stored.get(code, {}), **item}
        return self._shared_scientific_name_conflict(
            instance,
            new_name,
            data.get('confirm_shared_scientific_name') is True,
            stored.values(),
            validated_data.get('name') or instance.name,
        )

    def partial_update(self, request, *args, **kwargs):
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        return super().partial_update(request, *args, **kwargs)

    def destroy(self, request, *args, **kwargs):
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        from django.db.models.deletion import ProtectedError

        try:
            return super().destroy(request, *args, **kwargs)
        except ProtectedError:
            return api_error_response(
                code='species_has_protected_references',
                detail=(
                    'This species is referenced by catalogue host evidence or '
                    'companion relations and cannot be deleted.'
                ),
                status_code=status.HTTP_409_CONFLICT,
            )

    @staticmethod
    def _moderator_required_response() -> Response:
        return api_error_response(
            code='moderator_required',
            detail='Moderator privileges are required.',
            status_code=status.HTTP_403_FORBIDDEN,
        )

    @staticmethod
    def _proposal_status_error() -> Response:
        return api_error_response(
            code='proposal_not_pending',
            detail='Only pending crop species proposals can be reviewed.',
            status_code=status.HTTP_400_BAD_REQUEST,
        )

    @staticmethod
    def _apply_approval_scientific_name(species: CropSpecies, data: Any) -> Response | None:
        """Takes the moderator's edited scientific name, if the request sends one.

        Only the single-approval dialog sends ``scientific_name``; bulk
        approval omits it and keeps the proposed value. An empty string clears
        the name. Returns an error response for an invalid value.
        """
        if 'scientific_name' not in data:
            return None
        value = data.get('scientific_name')
        if value is None:
            value = ''
        if not isinstance(value, str):
            return api_error_response(
                code='invalid_scientific_name',
                detail='The scientific name must be text.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        scientific_name = ' '.join(value.split())
        max_length = CropSpecies._meta.get_field('scientific_name').max_length
        if max_length is not None and len(scientific_name) > max_length:
            return api_error_response(
                code='invalid_scientific_name',
                detail=f'The scientific name may have at most {max_length} characters.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        species.scientific_name = scientific_name
        return None

    @staticmethod
    def _apply_approval_eppo_fields(species: CropSpecies, data: Any) -> Response | None:
        """Apply optional moderator-edited EPPO code and matching source URL on approval."""
        from .eppo import collect_eppo_validation_errors

        if 'eppo_code' not in data and 'eppo_source_url' not in data:
            return None

        raw_code = data.get('eppo_code', species.eppo_code)
        raw_url = data.get('eppo_source_url', species.eppo_source_url)
        if raw_code is None:
            raw_code = ''
        if raw_url is None:
            raw_url = ''
        if not isinstance(raw_code, str):
            return api_error_response(
                code='invalid_eppo_code',
                detail='The EPPO code must be text.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        if not isinstance(raw_url, str):
            return api_error_response(
                code='invalid_eppo_source_url',
                detail='The EPPO source URL must be text.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        if 'eppo_code' in data and not raw_code.strip() and 'eppo_source_url' not in data:
            raw_url = ''

        code, url, errors = collect_eppo_validation_errors(raw_code, raw_url)
        if errors:
            error_code = 'invalid_eppo_code' if 'eppo_code' in errors else 'invalid_eppo_source_url'
            return api_error_response(
                code=error_code,
                detail=next(iter(errors.values())),
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        species.eppo_code = code
        species.eppo_source_url = url
        return None

    def _shared_scientific_name_review(
        self,
        species: CropSpecies,
        scientific_name: str,
        translations: Iterable[Mapping[str, Any]],
        name: str,
    ) -> dict[str, Any] | None:
        """Serialized review of a Latin name other published species already carry.

        ``None`` when no other published species carries it. ``name`` and
        ``translations`` are the names the species will have after the request.
        """
        context = self.get_serializer_context()
        review = review_shared_scientific_name(
            species,
            scientific_name,
            labeled_species_terms(name, translations),
            get_request_species_group_index(context),
        )
        if not review.species:
            return None
        return serialize_shared_scientific_name_review(
            review, get_request_language(context), get_request_region(context),
        )

    def _shared_scientific_name_conflict(
        self,
        species: CropSpecies,
        scientific_name: str,
        confirmed: bool,
        translations: Iterable[Mapping[str, Any]],
        name: str,
    ) -> Response | None:
        """Asks for confirmation when a scientific name is shared *and* a name resembles.

        A scientific name is not a species identity here (cabbage, kale and
        kohlrabi are all *Brassica oleracea*), so a shared one alone is only
        information (see ``shared_scientific_name_preview``). The request is
        answered with 409 ``shared_scientific_name`` only when a common name,
        synonym or regional name of the species is also similar to one of the
        sharing species, and the caller repeats it with
        ``confirm_shared_scientific_name`` after the moderator confirmed.
        """
        if confirmed or not scientific_name:
            return None
        review = self._shared_scientific_name_review(
            species, scientific_name, translations, name,
        )
        if review is None or not review['duplicate_signals']:
            return None
        return api_error_response(
            code='shared_scientific_name',
            detail=(
                'A published crop species with this scientific name also has a similar name.'
            ),
            status_code=status.HTTP_409_CONFLICT,
            **review,
        )

    @action(detail=True, methods=['get'], url_path='shared-scientific-name')
    def shared_scientific_name_preview(self, request: Request, pk: str | None = None) -> Response:
        """Published species that carry ``scientific_name`` (read-only, moderators only).

        Feeds the inline information of the approval and edit dialogs; the
        duplicate signals use the stored names of the species.
        """
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        species = get_object_or_404(CropSpecies.objects.prefetch_related('translations'), pk=pk)
        scientific_name = request.query_params.get('scientific_name', species.scientific_name)
        review = self._shared_scientific_name_review(
            species,
            scientific_name,
            [
                {
                    'common_name': translation.common_name,
                    'synonyms': translation.synonyms,
                    'regional_names': translation.regional_names,
                }
                for translation in species.translations.all()
            ],
            species.name,
        )
        return Response(review or {
            'species': [],
            'species_total': 0,
            'species_group': None,
            'duplicate_signals': [],
        })

    @action(detail=True, methods=['post'], url_path='approve')
    def approve(self, request, pk=None):
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        review_note = (request.data.get('review_note') or '').strip()
        with transaction.atomic():
            species = (
                CropSpecies.objects
                .select_for_update()
                .prefetch_related('translations')
                .get(pk=pk)
            )
            if not species.is_pending:
                return self._proposal_status_error()
            scientific_name_error = self._apply_approval_scientific_name(species, request.data)
            if scientific_name_error is not None:
                return scientific_name_error
            eppo_error = self._apply_approval_eppo_fields(species, request.data)
            if eppo_error is not None:
                return eppo_error
            translation_payload = _translation_payload_by_language(request.data.get('translations'))
            existing_translations = {
                translation.language_code: {
                    'language_code': translation.language_code,
                    'common_name': translation.common_name,
                    'synonyms': translation.synonyms,
                    'regional_names': translation.regional_names,
                }
                for translation in species.translations.all()
            }
            # Merge per field, not per language: the approval dialog sends only
            # the common names, and a language entry without `synonyms` /
            # `regional_names` must keep the stored ones instead of clearing
            # them. A field that is sent (even empty) still replaces.
            approved_translations = {
                **existing_translations,
                **{
                    code: {**existing_translations.get(code, {}), **item}
                    for code, item in translation_payload.items()
                },
            }
            missing_languages = [
                code
                for code in REQUIRED_PUBLIC_CROP_SPECIES_LANGUAGE_CODES
                if not (approved_translations.get(code, {}).get('common_name') or '').strip()
            ]
            if missing_languages:
                return api_error_response(
                    code='missing_required_translations',
                    detail='Required crop species translations are missing.',
                    status_code=status.HTTP_400_BAD_REQUEST,
                    missing_languages=missing_languages,
                )
            from farm.utils import normalize_text

            identity_queries = [
                services.build_exact_species_identity_query(
                    normalize_text(item['common_name']) or ''
                )
                for item in approved_translations.values()
                if (item.get('common_name') or '').strip()
            ]
            duplicate_query = (
                identity_queries[0] if identity_queries
                else services.build_exact_species_identity_query(species.name_normalized)
            )
            for query in identity_queries[1:]:
                duplicate_query |= query
            duplicate = CropSpecies.objects.filter(
                status=CropSpecies.STATUS_PUBLISHED,
            ).filter(duplicate_query).exclude(pk=species.pk).first()
            if duplicate is not None:
                return api_error_response(
                    code='duplicate_crop_species',
                    detail='A published crop species with this name already exists.',
                    status_code=status.HTTP_409_CONFLICT,
                    duplicate={'id': duplicate.id, 'name': duplicate.name},
                )
            # Bulk approval sends no scientific name and is never asked.
            shared_name_error = None if 'scientific_name' not in request.data else (
                self._shared_scientific_name_conflict(
                    species,
                    species.scientific_name,
                    request.data.get('confirm_shared_scientific_name') is True,
                    approved_translations.values(),
                    approved_translations['en']['common_name'],
                )
            )
            if shared_name_error is not None:
                return shared_name_error
            CropSpeciesSerializer._write_translations(species, list(approved_translations.values()))
            if hasattr(species, '_prefetched_objects_cache'):
                species._prefetched_objects_cache = {}
            species.name = approved_translations['en']['common_name']
            species.status = CropSpecies.STATUS_PUBLISHED
            species.reviewed_by = request.user
            species.reviewed_at = timezone.now()
            species.review_note = review_note
            species.rejection_undo_token = None
            species.rejection_undo_expires_at = None
            species.rejection_undo_snapshot = {}
            species.save(update_fields=[
                'name', 'name_normalized', 'scientific_name', 'eppo_code', 'eppo_source_url',
                'status', 'reviewed_by', 'reviewed_at', 'review_note',
                'rejection_undo_token', 'rejection_undo_expires_at', 'rejection_undo_snapshot',
            ])
            services.sync_public_crop_names_for_species(species, user=request.user)
        services.apply_public_crop_species_relinks_for_approved_species(species, request.user)
        services.notify_species_proposal_reviewed(species)
        return Response(self.get_serializer(species).data)

    @action(detail=True, methods=['post'], url_path='reject')
    def reject(self, request: Request, pk: str | None = None) -> Response:
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        body_error = self._invalid_body_response(request)
        if body_error is not None:
            return body_error
        raw_note = request.data.get('review_note')
        review_note = raw_note.strip() if isinstance(raw_note, str) else ''
        try:
            species = services.reject_crop_species_proposal(
                species_id=pk or '',
                moderator=request.user,
                review_note=review_note,
            )
        except CropSpecies.DoesNotExist:
            raise Http404('No CropSpecies matches the given query.') from None
        except services.CropSpeciesRejectionError as error:
            return api_error_response(
                code=error.code,
                detail=error.detail,
                status_code=error.status_code,
            )
        data = dict(self.get_serializer(species).data)
        if species.rejection_undo_token and species.rejection_undo_expires_at:
            data['rejection_undo'] = {
                'token': species.rejection_undo_token,
                'expires_at': species.rejection_undo_expires_at.isoformat(),
                'window_seconds': services.REJECTION_UNDO_WINDOW_SECONDS,
            }
        return Response(data)

    @action(detail=True, methods=['post'], url_path='undo-reject')
    def undo_reject(self, request: Request, pk: str | None = None) -> Response:
        """Undo a recent crop species proposal rejection within its undo window (#3400)."""
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        body_error = self._invalid_body_response(request)
        if body_error is not None:
            return body_error
        try:
            species = services.undo_reject_crop_species_proposal(
                species_id=pk or '',
                moderator=request.user,
                undo_token=request.data.get('undo_token'),
            )
        except CropSpecies.DoesNotExist:
            raise Http404('No CropSpecies matches the given query.') from None
        except services.CropSpeciesRejectionError as error:
            return api_error_response(
                code=error.code,
                detail=error.detail,
                status_code=error.status_code,
            )
        return Response(self.get_serializer(species).data)

    @action(detail=True, methods=['get'], url_path='unflag-preview')
    def unflag_preview(self, request: Request, pk: str | None = None) -> Response:
        """Preview all dependent library and project relations before unflagging a group."""
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        species = self.get_object()
        if not species.is_species_group:
            return api_error_response(
                code='not_a_species_group',
                detail='This crop species is not currently marked as a species group.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        from farm.services.species_group_unflag import build_species_group_unflag_preview

        context = self.get_serializer_context()
        preview = build_species_group_unflag_preview(
            species,
            language=get_request_language(context),
            region=get_request_region(context),
        )
        return Response(preview)

    @action(detail=True, methods=['post'], url_path='unflag')
    def unflag(self, request: Request, pk: str | None = None) -> Response:
        """Remove ``is_species_group`` from a species, splitting dependent relations if any."""
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        species = self.get_object()
        body_error = self._invalid_body_response(request)
        if body_error is not None:
            return body_error
        try:
            split = serializers.BooleanField().to_internal_value(
                request.data.get('split', False),
            )
        except serializers.ValidationError:
            return api_error_response(
                code='invalid_split',
                detail='"split" must be a boolean.',
                status_code=status.HTTP_400_BAD_REQUEST,
            )
        from farm.services.species_group_unflag import (
            SpeciesGroupUnflagError,
            unflag_species_group,
        )

        try:
            result = unflag_species_group(species, actor=request.user, split=split)
        except SpeciesGroupUnflagError as error:
            return api_error_response(
                code=error.code,
                detail=error.detail,
                status_code=error.status_code,
            )
        refreshed = self.get_queryset().get(pk=result['species'].pk)
        return Response({
            'species': self.get_serializer(refreshed).data,
            'split_project_relations': result['split_project_relations'],
            'created_project_relations': result['created_project_relations'],
            'split_library_entries': result['split_library_entries'],
        })

    @action(detail=True, methods=['get'], url_path='revisions')
    def revisions(self, request: Request, pk: str | None = None) -> Response:
        """Audit log of moderator edits and species-group flag toggles for one species."""
        if not is_public_library_moderator(request.user):
            return self._moderator_required_response()
        species = self.get_object()
        rows = species.revisions.select_related('actor__public_profile').order_by(
            '-created_at', '-pk',
        )[:50]
        return Response(CropSpeciesRevisionSerializer(rows, many=True).data)


def _moderator_role_error_response(error: moderator_services.ModeratorRoleError) -> Response:
    extra = {'field': error.field} if error.field is not None else {}
    return api_error_response(
        code=error.code, detail=error.detail, status_code=error.status_code, **extra,
    )


def _admin_required_response() -> Response:
    return api_error_response(
        code='admin_required',
        detail='Administrator privileges are required.',
        status_code=status.HTTP_403_FORBIDDEN,
    )


def _moderator_session_error(request: Request) -> Response | None:
    if request.auth is not None:
        return api_error_response(
            code='session_required',
            detail='Moderation team details are available in the web app only.',
            status_code=status.HTTP_403_FORBIDDEN,
        )
    if not is_moderator_browser_session(request):
        return api_error_response(
            code='moderator_required',
            detail='Moderator privileges are required.',
            status_code=status.HTTP_403_FORBIDDEN,
        )
    return None


def _path_id(value: str | None) -> int:
    """A URL id as int; anything else matches no row."""
    return int(value) if value and value.isascii() and value.isdigit() else 0


class PublicLibraryModeratorRequestViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    """Moderator access requests for the public crop library.

    A request is what an admin decided on, so nobody can change or delete it.
    """

    serializer_class = PublicLibraryModeratorRequestSerializer
    permission_classes = [
        permissions.IsAuthenticated, ApiTokenAccessPermission, CropLibraryTokenAccessPermission,
    ]

    def get_queryset(self):
        queryset = PublicLibraryModeratorRequest.objects.select_related(
            'user__public_profile',
            'reviewed_by__public_profile',
        )
        if is_public_library_admin(self.request.user):
            status_filter = (self.request.query_params.get('status') or '').strip()
            return queryset.filter(status=status_filter) if status_filter else queryset
        return queryset.filter(user=self.request.user)

    def list(self, request, *args, **kwargs):
        if not is_public_library_admin(request.user):
            return _admin_required_response()
        return super().list(request, *args, **kwargs)

    def create(self, request, *args, **kwargs):
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        try:
            with transaction.atomic():
                moderator_services.ensure_may_apply(request.user)
                serializer = self.get_serializer(data=request.data)
                serializer.is_valid(raise_exception=True)
                request_row = serializer.save(user=request.user)
                services.notify_admins_of_moderator_request(request_row)
        except moderator_services.ModeratorRoleError as error:
            return _moderator_role_error_response(error)
        return Response(self.get_serializer(request_row).data, status=status.HTTP_201_CREATED)

    @action(detail=False, methods=['get'], url_path='mine')
    def mine(self, request):
        latest_request = (
            PublicLibraryModeratorRequest.objects
            .filter(user=request.user)
            .order_by('-created_at')
            .first()
        )
        invitation = (
            PublicLibraryModeratorInvitation.objects
            .filter(user=request.user)
            .values('id', 'created_at')
            .first()
        )
        is_mod = is_public_library_moderator(request.user)
        return Response({
            'is_moderator': is_mod,
            'can_give_up': (
                not is_public_library_admin(request.user)
                and has_public_library_moderator_role(request.user)
            ),
            'profile': (
                moderator_services.moderator_profile_dict(request.user)
                if is_mod and is_moderator_browser_session(request)
                else None
            ),
            'invitation': invitation,
            'request': (
                self.get_serializer(latest_request).data
                if latest_request is not None
                else None
            ),
        })

    def _review(self, request: Request, pk: str | None, *, approve: bool) -> Response:
        if not is_public_library_admin(request.user):
            return _admin_required_response()
        try:
            moderator_request = moderator_services.review_request(
                admin=request.user,
                request_id=_path_id(pk),
                approve=approve,
                review_note=(request.data.get('review_note') or '').strip(),
            )
        except moderator_services.ModeratorRoleError as error:
            return _moderator_role_error_response(error)
        return Response(self.get_serializer(moderator_request).data)

    @action(detail=True, methods=['post'], url_path='approve')
    def approve(self, request, pk=None):
        return self._review(request, pk, approve=True)

    @action(detail=True, methods=['post'], url_path='reject')
    def reject(self, request, pk=None):
        return self._review(request, pk, approve=False)


class PublicLibraryModeratorViewSet(viewsets.ViewSet):
    """Who moderates the public crop library; admins list and remove (#2923),
    moderators read the team list and manage their own team profile (#3166)."""

    permission_classes = [
        permissions.IsAuthenticated, ApiTokenAccessPermission, CropLibraryTokenAccessPermission,
    ]

    @extend_schema(responses=serializers.DictField())
    def list(self, request: Request) -> Response:
        if not is_public_library_admin(request.user):
            return _admin_required_response()
        return Response({
            'moderators': PublicLibraryModeratorSerializer(
                moderator_services.role_holders(), many=True,
            ).data,
            'invitations': PublicLibraryModeratorInvitationSerializer(
                moderator_services.open_invitations(), many=True,
            ).data,
        })

    @extend_schema(responses=serializers.DictField())
    @action(detail=False, methods=['get'], url_path='team')
    def team(self, request: Request) -> Response:
        """Moderator browser sessions: team names, languages and admin mark only (#3166)."""
        if (forbidden := _moderator_session_error(request)) is not None:
            return forbidden
        return Response({
            'members': PublicLibraryModeratorTeamMemberSerializer(
                moderator_services.team_members(), many=True,
            ).data,
        })

    @extend_schema(
        request=PublicLibraryModeratorProfileSerializer,
        responses=PublicLibraryModeratorProfileSerializer,
    )
    @action(detail=False, methods=['get', 'patch'], url_path='me')
    def me(self, request: Request) -> Response:
        """Moderator browser sessions: read or update own team name and languages (#3166)."""
        if (forbidden := _moderator_session_error(request)) is not None:
            return forbidden
        if request.method == 'GET':
            return Response(moderator_services.moderator_profile_dict(request.user))
        if is_active_guest_demo_user(request.user):
            return guest_demo_forbidden_response()
        data = request.data if isinstance(request.data, Mapping) else {}
        try:
            profile = moderator_services.update_own_profile(
                user=request.user,
                team_name=data.get('team_name'),
                languages=data.get('languages'),
            )
        except moderator_services.ModeratorRoleError as error:
            return _moderator_role_error_response(error)
        return Response({
            'team_name': profile.team_name,
            'languages': list(profile.languages),
        })

    @action(detail=True, methods=['post'], url_path='remove')
    def remove(self, request: Request, pk: str | None = None) -> Response:
        if not is_public_library_admin(request.user):
            return _admin_required_response()
        try:
            moderator_services.remove_moderator(admin=request.user, user_id=_path_id(pk))
        except moderator_services.ModeratorRoleError as error:
            return _moderator_role_error_response(error)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['post'], url_path='give-up')
    def give_up(self, request: Request) -> Response:
        try:
            moderator_services.give_up_role(user=request.user)
        except moderator_services.ModeratorRoleError as error:
            return _moderator_role_error_response(error)
        return Response(status=status.HTTP_204_NO_CONTENT)


class PublicLibraryModeratorInvitationViewSet(viewsets.ViewSet):
    """Admins invite and withdraw; the invited account accepts or declines (#2923)."""

    permission_classes = [
        permissions.IsAuthenticated, ApiTokenAccessPermission, CropLibraryTokenAccessPermission,
    ]

    @extend_schema(
        request=PublicLibraryModeratorInviteSerializer,
        responses=PublicLibraryModeratorInvitationSerializer,
    )
    def create(self, request: Request) -> Response:
        if not is_public_library_admin(request.user):
            return _admin_required_response()
        serializer = PublicLibraryModeratorInviteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            invitation = moderator_services.invite_moderator(
                admin=request.user, email=serializer.validated_data['email'],
            )
        except moderator_services.ModeratorRoleError as error:
            return _moderator_role_error_response(error)
        return Response(
            PublicLibraryModeratorInvitationSerializer(invitation).data,
            status=status.HTTP_201_CREATED,
        )

    @action(detail=True, methods=['post'], url_path='withdraw')
    def withdraw(self, request: Request, pk: str | None = None) -> Response:
        if not is_public_library_admin(request.user):
            return _admin_required_response()
        try:
            moderator_services.withdraw_invitation(admin=request.user, invitation_id=_path_id(pk))
        except moderator_services.ModeratorRoleError as error:
            return _moderator_role_error_response(error)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def _answer(self, request: Request, pk: str | None, *, accept: bool) -> Response:
        data = request.data if isinstance(request.data, Mapping) else {}
        try:
            moderator_services.answer_invitation(
                user=request.user,
                invitation_id=_path_id(pk),
                accept=accept,
                team_name=data.get('team_name') if accept else None,
                languages=data.get('languages') if accept else None,
            )
        except moderator_services.ModeratorRoleError as error:
            return _moderator_role_error_response(error)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=['post'], url_path='accept')
    def accept(self, request: Request, pk: str | None = None) -> Response:
        return self._answer(request, pk, accept=True)

    @action(detail=True, methods=['post'], url_path='decline')
    def decline(self, request: Request, pk: str | None = None) -> Response:
        return self._answer(request, pk, accept=False)


class PublicLibraryModeratorRoleEventViewSet(viewsets.ReadOnlyModelViewSet):
    """The record of role changes, for library admins only (#2923)."""

    serializer_class = PublicLibraryModeratorRoleEventSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        return moderator_services.role_events()

    def list(self, request, *args, **kwargs):
        if not is_public_library_admin(request.user):
            return _admin_required_response()
        return super().list(request, *args, **kwargs)

    def retrieve(self, request, *args, **kwargs):
        if not is_public_library_admin(request.user):
            return _admin_required_response()
        return super().retrieve(request, *args, **kwargs)


class CropViewSet(viewsets.ReadOnlyModelViewSet):
    """Published crops: list/retrieve, plus an exact-match lookup."""

    serializer_class = CropSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        params = self.request.query_params
        return services.list_published_crops(
            query=params.get('q') or '',
            name=params.get('name') or '',
            variety=params.get('variety') or '',
        )

    @action(detail=False, methods=['get'], url_path='match')
    def match(self, request):
        crop = services.find_exact_crop_match(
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


class PlantFamilyViewSet(viewsets.ReadOnlyModelViewSet):
    """Global family list with admin-only translation maintenance.

    Not project-scoped and unpaginated: the list is small and every crop form
    needs all of it. ``display_name`` follows the request language.
    """

    serializer_class = PlantFamilySerializer
    pagination_class = None
    lookup_value_regex = '[^/]+'
    permission_classes = [
        permissions.IsAuthenticated, ApiTokenAccessPermission, CropLibraryTokenAccessPermission,
    ]
    api_token_actions = {'list', 'retrieve'}
    crop_library_token_actions = {'list', 'retrieve', 'translations'}

    def get_queryset(self):
        return PlantFamily.objects.prefetch_related('translations')

    @extend_schema(request=PlantFamilyTranslationsUpdateSerializer, responses=PlantFamilySerializer)
    @action(detail=True, methods=['patch'], url_path='translations')
    def translations(self, request: Request, pk: str | None = None) -> Response:
        if not is_public_library_admin(request.user):
            return api_error_response(
                code='admin_required',
                detail='Only platform admins may edit plant family translations.',
                status_code=status.HTTP_403_FORBIDDEN,
            )
        family = self.get_object()
        serializer = PlantFamilyTranslationsUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        with transaction.atomic():
            family = PlantFamily.objects.select_for_update().get(pk=family.pk)
            for code, name in serializer.validated_data['translations'].items():
                PlantFamilyTranslation.objects.update_or_create(
                    family=family, language_code=code, defaults={'name': name},
                )
        family = self.get_queryset().get(pk=family.pk)
        return Response(self.get_serializer(family).data)
