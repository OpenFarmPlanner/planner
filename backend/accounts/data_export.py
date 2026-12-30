from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from allauth.socialaccount.models import SocialAccount
from django.contrib.auth import get_user_model
from django.db.models import Model, Q, QuerySet
from django.utils import timezone

from accounts.models import (
    AccountDeletionRequest,
    DocumentConsent,
    GuestDemoSession,
    PublicProfile,
    UserProjectSettings,
)
from community.models import CommunityReply, CommunityTopic, CommunityVote
from crops.models import (
    CropSpecies,
    PlantHealthEntry,
    PublicLibraryModeratorInvitation,
    PublicLibraryModeratorProfile,
    PublicLibraryModeratorRequest,
    PublicLibraryModeratorRoleEvent,
)
from farm.models import (
    BatchOperation,
    Bed,
    BedLayout,
    Crop,
    CropCompanion,
    CropGrowingMethod,
    CropImportDraft,
    CropLibraryUsageDay,
    CropLoss,
    CropRevision,
    CropSupplierData,
    CropTaskTemplate,
    CropTimingWindow,
    EntityRevision,
    Feedback,
    Field,
    FieldLayout,
    GrowingAreaGeometryVersion,
    HarvestAllocation,
    HarvestRecord,
    Location,
    McpOAuthGrantProject,
    MediaFile,
    NoteAttachment,
    ParcelRotationGroup,
    ParcelRotationMember,
    PlantingPlan,
    Project,
    ProjectActionDay,
    ProjectActiveUserDay,
    ProjectApiToken,
    ProjectChangeDay,
    ProjectInvitation,
    ProjectMembership,
    ProjectRevision,
    PublicCrop,
    PublicCropChangeProposal,
    PublicCropDiscussionComment,
    PublicCropDiscussionTopic,
    PublicCropReport,
    PublicCropSpeciesRelinkRequest,
    PublicCropTradeNameEvent,
    RetainedUpload,
    Season,
    SeasonPattern,
    SeedPackage,
    Supplier,
    Task,
)
from farm.projects.tabular_export import project_domain_rows
from farm.services.change_packages import (
    SPECIES_CORRECTION_KEY,
    exported_change_packages_of_account,
)
from farm.services.contribution_messages import exported_messages_of_account
from farm.services.contribution_notes import exported_internal_notes_of_account
from farm.services.moderation_queue import strip_internal_proposed_data
from farm.services.public_crop_proposal_dedupe import CONTRIBUTOR_NOTE_KEY

User = get_user_model()


def build_personal_data_export(user: User) -> dict[str, Any]:
    """Build a structured self-service export for the authenticated user."""
    project_ids = list(
        ProjectMembership.objects.filter(
            user=user,
            project__is_active=True,
            project__deleted_at__isnull=True,
        ).values_list('project_id', flat=True)
    )

    return {
        'schema_version': 1,
        'generated_at': timezone.now(),
        'account': _build_account_export(user),
        'memberships': _serialize_queryset(
            ProjectMembership.objects.select_related('project')
            .filter(user=user)
            .order_by('project__name', 'id')
        ),
        'projects': _build_projects_export(user=user, project_ids=project_ids),
        'feedback': _serialize_queryset(
            Feedback.objects.filter(user=user).order_by('created_at', 'id'),
            exclude=('user_id',),
        ),
        'public_library_change_proposals': _build_change_proposals_export(user),
        'public_library_species_relink_requests': _serialize_queryset(
            PublicCropSpeciesRelinkRequest.objects.filter(requested_by=user)
            .order_by('created_at', 'id'),
            exclude=('requested_by_id',),
        ),
        'public_library_discussion_topics': _serialize_queryset(
            PublicCropDiscussionTopic.objects.filter(created_by=user).order_by('created_at', 'id'),
            exclude=('created_by_id',),
        ),
        'public_library_discussion_comments': _serialize_queryset(
            PublicCropDiscussionComment.objects.filter(created_by=user)
            .order_by('created_at', 'id'),
            # A moderator may have deleted the comment; their account is not exported.
            exclude=('created_by_id', 'deleted_by_id'),
        ),
        **_build_community_export(user),
        'crop_species_proposals': _serialize_queryset(
            CropSpecies.objects.filter(proposed_by=user).order_by('id'),
            exclude=('proposed_by_id', 'reviewed_by_id', 'name_normalized'),
        ),
        'plant_health_proposals': _serialize_queryset(
            PlantHealthEntry.objects.filter(proposed_by=user).order_by('created_at', 'id'),
            exclude=(
                'proposed_by_id', 'reviewed_by_id', 'name_normalized',
                'scientific_name_normalized', 'search_text',
            ),
        ),
        'moderator_requests': _serialize_queryset(
            PublicLibraryModeratorRequest.objects.filter(user=user).order_by('created_at', 'id'),
            exclude=('user_id', 'reviewed_by_id'),
        ),
        'moderator_invitations': _serialize_queryset(
            PublicLibraryModeratorInvitation.objects.filter(user=user).order_by('created_at', 'id'),
            exclude=('user_id', 'invited_by_id'),
        ),
        'moderator_role_events': _serialize_queryset(
            PublicLibraryModeratorRoleEvent.objects.filter(user=user).order_by('created_at', 'id'),
            exclude=('user_id', 'actor_id'),
        ),
        'moderator_profile': _build_moderator_profile_export(user),
        'public_library_contributions': _serialize_queryset(
            PublicCrop.objects.filter(created_by=user).order_by('name', 'variety', 'id')
        ),
        'public_library_trade_name_changes': _serialize_queryset(
            PublicCropTradeNameEvent.objects.filter(created_by=user).order_by('created_at', 'id')
        ),
        # Own messages on crop-library contributions (#2753); never other people's.
        'public_library_contribution_messages': exported_messages_of_account(user),
        # Own written internal moderation notes (#3166); never notes others wrote.
        'public_library_internal_notes': exported_internal_notes_of_account(user),
        # Packages of changes the account's API tokens prepared (#2931).
        'public_library_change_packages': exported_change_packages_of_account(user),
        # Who resolved a report is the moderator's data, not the reporter's.
        'public_library_reports': _serialize_queryset(
            PublicCropReport.objects.filter(reported_by=user).order_by('created_at', 'id'),
            exclude=('resolved_by_id',),
        ),
    }


def _build_community_export(user: User) -> dict[str, list[dict[str, Any]]]:
    """Own topics, replies and votes, removed ones included; never a moderator's account."""
    return {
        'community_topics': _serialize_queryset(
            CommunityTopic.objects.filter(created_by=user).order_by('created_at', 'id'),
            exclude=('created_by_id', 'deleted_by_id', 'search_title', 'search_body'),
        ),
        'community_replies': _serialize_queryset(
            CommunityReply.objects.filter(created_by=user).order_by('created_at', 'id'),
            exclude=('created_by_id', 'deleted_by_id'),
        ),
        'community_votes': _serialize_queryset(
            CommunityVote.objects.filter(user=user).order_by('created_at', 'id'),
            exclude=('user_id',),
        ),
    }


def _build_moderator_profile_export(user: User) -> dict[str, Any] | None:
    profile = PublicLibraryModeratorProfile.objects.filter(user=user).first()
    if profile is None:
        return None
    return {
        'team_name': profile.team_name,
        'languages': list(profile.languages or []),
        'updated_at': _to_json_value(profile.updated_at),
    }


# What the contributor sees of an own contribution ("My contributions"), without
# the reviewing moderator's account and the internal review bookkeeping.
_CHANGE_PROPOSAL_EXPORT_FIELDS = (
    'id', 'public_crop_id', 'source_project_id', 'source_crop_id', 'kind', 'status', 'summary',
    'proposed_data', 'proposed_provenance', 'base_version', 'revision', 'live_version',
    'origin_api', 'origin_declared_agent', 'group_decisions', 'review_note', 'routing',
    'consolidation_events', 'merged_into_id', 'paired_contribution_id', 'reviewed_at',
    'withdrawn_at', 'reverted_at', 'package_id', 'created_at', 'updated_at',
)


def _build_change_proposals_export(user: User) -> list[dict[str, Any]]:
    proposals = PublicCropChangeProposal.objects.filter(proposed_by=user).order_by(
        'created_at', 'id',
    )
    return [_serialize_change_proposal(proposal) for proposal in proposals]


def _serialize_change_proposal(proposal: PublicCropChangeProposal) -> dict[str, Any]:
    stored = proposal.proposed_data
    # A malformed old row must not break the whole download.
    proposed_data = stored if isinstance(stored, dict) else {}
    return {
        **_serialize_instance(proposal, _CHANGE_PROPOSAL_EXPORT_FIELDS),
        'proposed_data': strip_internal_proposed_data(proposed_data),
        # The contributor's own words and values, stored under internal keys.
        'contributor_note': proposed_data.get(CONTRIBUTOR_NOTE_KEY, ''),
        'rejected_new_entry_values': proposed_data.get('_rejected_new_entry_values', {}),
        'species_correction': proposed_data.get(SPECIES_CORRECTION_KEY, {}),
    }


def _build_account_export(user: User) -> dict[str, Any]:
    public_profile = PublicProfile.objects.filter(user=user).first()
    project_settings = UserProjectSettings.objects.filter(user=user).first()
    deletion = AccountDeletionRequest.objects.filter(user=user).first()

    return {
        'id': user.id,
        'email': user.email,
        'display_name': user.get_full_name(),
        'public_display_name': public_profile.public_display_name if public_profile else '',
        'is_active': user.is_active,
        'date_joined': user.date_joined,
        'last_login': user.last_login,
        'project_settings': _serialize_instance(project_settings) if project_settings else None,
        'account_deletion_request': _serialize_instance(deletion) if deletion else None,
        'document_consents': _serialize_queryset(
            DocumentConsent.objects.filter(user=user).order_by('document', 'version', 'accepted_at')
        ),
        'social_logins': _build_social_logins_export(user),
    }


def _build_social_logins_export(user: User) -> list[dict[str, Any]]:
    """Export the linked provider identities without their raw profile payloads."""
    return [
        {
            'provider': account.provider,
            'provider_user_id': account.uid,
            'connected_at': _to_json_value(account.date_joined),
        }
        for account in SocialAccount.objects.filter(user=user).order_by('provider', 'id')
    ]


def _build_projects_export(
    *,
    user: User,
    project_ids: list[int],
) -> list[dict[str, Any]]:
    projects = Project.objects.filter(id__in=project_ids).order_by('name', 'id')
    return [_build_project_export(user=user, project=project) for project in projects]


def _build_project_export(*, user: User, project: Project) -> dict[str, Any]:
    export: dict[str, Any] = {'project': _serialize_instance(project)}
    for domain in PROJECT_EXPORT_DOMAINS:
        export[domain.key] = [
            _serialize_instance(instance, domain.fields)
            for instance in domain.rows(user, project)
        ]
    return export


@dataclass(frozen=True)
class ProjectExportDomain:
    """One list inside each entry of ``projects``: its key, model and rows."""

    key: str
    model: type[Model]
    rows: Callable[[User, Project], QuerySet[Any]]
    # Attribute names to export; all concrete fields when empty.
    fields: tuple[str, ...] = ()


def _project_rows(
    model: type[Model], *ordering: str, manager: str = 'objects',
) -> Callable[[User, Project], QuerySet[Any]]:
    def rows(user: User, project: Project) -> QuerySet[Any]:
        return getattr(model, manager).filter(project=project).order_by(*ordering)

    return rows


def _shared_rows(model: type[Model]) -> Callable[[User, Project], QuerySet[Any]]:
    """Scope a domain exactly like the whole-project export, archived rows included."""

    def rows(user: User, project: Project) -> QuerySet[Any]:
        return project_domain_rows(model, project).order_by('pk')

    return rows


def _shared_domain(
    key: str, model: type[Model], fields: tuple[str, ...] = (),
) -> ProjectExportDomain:
    return ProjectExportDomain(key, model, _shared_rows(model), fields)


def _invitation_rows(user: User, project: Project) -> QuerySet[ProjectInvitation]:
    return _visible_invitations_for_user(user=user, project=project)


PROJECT_EXPORT_DOMAINS: tuple[ProjectExportDomain, ...] = (
    ProjectExportDomain(
        'memberships', ProjectMembership, _project_rows(ProjectMembership, 'user_id', 'id'),
    ),
    ProjectExportDomain('invitations', ProjectInvitation, _invitation_rows),
    ProjectExportDomain('locations', Location, _project_rows(Location, 'name', 'id')),
    ProjectExportDomain('fields', Field, _project_rows(Field, 'location_id', 'name', 'id')),
    ProjectExportDomain('beds', Bed, _project_rows(Bed, 'field_id', 'name', 'id')),
    ProjectExportDomain('field_layouts', FieldLayout, _project_rows(FieldLayout, 'field_id')),
    ProjectExportDomain('bed_layouts', BedLayout, _project_rows(BedLayout, 'bed_id')),
    ProjectExportDomain('suppliers', Supplier, _project_rows(Supplier, 'name', 'id')),
    ProjectExportDomain(
        'crops', Crop, _project_rows(Crop, 'name', 'variety', 'id', manager='all_objects'),
    ),
    ProjectExportDomain(
        'crop_supplier_data', CropSupplierData,
        _project_rows(CropSupplierData, 'crop_id', 'supplier_id', 'id'),
    ),
    ProjectExportDomain(
        'crop_companions', CropCompanion, _project_rows(CropCompanion, 'crop_id', 'id'),
    ),
    ProjectExportDomain(
        'seed_packages', SeedPackage,
        _project_rows(SeedPackage, 'crop_id', 'size_unit', 'size_value', 'id'),
    ),
    ProjectExportDomain(
        'planting_plans', PlantingPlan, _project_rows(PlantingPlan, '-planting_date', 'id'),
    ),
    ProjectExportDomain('tasks', Task, _project_rows(Task, 'due_date', '-created_at', 'id')),
    ProjectExportDomain(
        'note_attachments', NoteAttachment, _project_rows(NoteAttachment, '-created_at', 'id'),
    ),
    ProjectExportDomain(
        'history', EntityRevision, _project_rows(EntityRevision, '-created_at', 'id'),
    ),
    _shared_domain('season_patterns', SeasonPattern),
    _shared_domain('seasons', Season),
    _shared_domain('parcel_rotation_groups', ParcelRotationGroup),
    _shared_domain('parcel_rotation_members', ParcelRotationMember),
    _shared_domain('geometry_versions', GrowingAreaGeometryVersion),
    _shared_domain('crop_growing_methods', CropGrowingMethod),
    _shared_domain('crop_timing_windows', CropTimingWindow),
    _shared_domain('crop_task_templates', CropTaskTemplate),
    _shared_domain('crop_losses', CropLoss),
    _shared_domain('harvest_records', HarvestRecord),
    _shared_domain('harvest_allocations', HarvestAllocation),
    # Metadata only; storage paths and content hashes stay internal.
    _shared_domain('media_files', MediaFile, ('id', 'project_id', 'uploaded_at')),
)

# Models related to a project or to exported project data that are not part of
# ``projects``. ``accounts.tests.test_data_export`` fails when a new one is in
# neither list. See docs/account-data-export.md.
PROJECT_EXPORT_EXCLUSIONS: dict[type[Model], str] = {
    ProjectApiToken: 'API credential, managed under account settings.',
    McpOAuthGrantProject: 'Part of an AI connection (credential), managed under account settings.',
    CropImportDraft: 'Import preview that expires after two hours.',
    RetainedUpload: 'Internal storage cleanup bookkeeping.',
    BatchOperation: 'Groups history entries for undo; its label can name another member.',
    CropRevision: 'Deprecated crop history, only kept until cleanup removes it.',
    ProjectRevision: 'Deprecated project snapshots, only kept until cleanup removes them.',
    CropLibraryUsageDay: 'Operator usage statistics.',
    ProjectChangeDay: 'Operator usage statistics.',
    ProjectActionDay: 'Operator usage statistics.',
    ProjectActiveUserDay: 'Operator usage statistics.',
    PublicCrop: 'Crop library entry; the user\'s own are in public_library_contributions.',
    PublicCropChangeProposal: (
        'Account-level: the user\'s own are in public_library_change_proposals.'
    ),
    Feedback: 'Account-level: the user\'s own is in feedback.',
    UserProjectSettings: 'Account-level: in account.project_settings.',
    GuestDemoSession: 'Guest demo bookkeeping; guest accounts cannot download an export.',
}


def _visible_invitations_for_user(*, user: User, project: Project) -> QuerySet[ProjectInvitation]:
    normalized_email = User.objects.normalize_email(user.email).lower().strip()
    return ProjectInvitation.objects.filter(project=project).filter(
        Q(email_normalized=normalized_email)
        | Q(invited_by=user)
        | Q(accepted_by=user)
        | Q(revoked_by=user)
    ).order_by('-created_at', 'id')


def _serialize_queryset(
    queryset: QuerySet[Model], exclude: tuple[str, ...] = (),
) -> list[dict[str, Any]]:
    return [
        {
            key: value
            for key, value in _serialize_instance(instance).items()
            if key not in exclude
        }
        for instance in queryset
    ]


def _serialize_instance(instance: Model, fields: tuple[str, ...] = ()) -> dict[str, Any]:
    names = fields or tuple(field.attname for field in instance._meta.concrete_fields)
    return {name: _to_json_value(getattr(instance, name)) for name in names}


def _to_json_value(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, Decimal):
        return str(value)
    if hasattr(value, 'name'):
        return value.name
    return value
