from django.urls import include, path
from rest_framework.routers import DefaultRouter, SimpleRouter

from farm.structure.geometry_views import (
    GrowingAreaGeometryConfirmView,
    GrowingAreaGeometryPreviewView,
    GrowingAreaGeometryTimelineView,
    GrowingAreaGeometryView,
    GrowingAreaRemovalConfirmView,
    GrowingAreaRemovalPreviewView,
    MixedAreaRemovalConfirmView,
    ParcelBedLengthResetView,
)
from farm.structure.import_views import (
    GrowingAreaImportApplyView,
    GrowingAreaImportPreviewView,
)
from farm.structure.parcel_rotation import ParcelRotationGroupViewSet

from .agent_api.views import (
    AgentContextView,
    AgentOpenApiSchemaView,
    AgentProjectsView,
    CropImportApplyView,
    CropImportDraftView,
    CropImportPreviewView,
    ProjectApiTokenViewSet,
)
from .common.views import DeployAnnouncementView, VersionView
from .crops.views import (
    CropCompanionViewSet,
    CropSupplierDataViewSet,
    CropViewSet,
    PublicCropViewSet,
    SeedDemandListView,
    SeedPackageViewSet,
    SupplierViewSet,
    YoungPlantDemandListView,
)
from .crops.views.bulk_deletion import (
    BulkCropDeletionPreviewView,
    BulkCropDeletionView,
    BulkCropRecoveryView,
)
from .crops.views.bulk_library_update import (
    BulkCropLibraryUpdateApplyView,
    BulkCropLibraryUpdatePreviewView,
)
from .crops.views.contribution_messages import (
    ContributorMessagesViewSet,
    ModeratorMessagesViewSet,
)
from .crops.views.contribution_notes import ModeratorInternalNotesViewSet
from .crops.views.contributions import (
    MyContributionsViewSet,
    ProjectContributionsViewSet,
)
from .crops.views.library_contribution_moderation import (
    ContributionPolicyView,
    ContributionStatsView,
    ContributorTrustDetailView,
    ContributorTrustListView,
    LiveContributionViewSet,
)
from .crops.views.moderation_queue import (
    PublicCropModerationQueueViewSet,
    PublicCropModerationSuggestionView,
)
from .crops.views.species_changes import CropSpeciesChangeViewSet
from .crops.views.species_review import (
    CropSpeciesReviewApplyView,
    CropSpeciesReviewOptionView,
    CropSpeciesReviewView,
)
from .crops.views.task_templates import CropTaskTemplateViewSet
from .feedback.views import FeedbackView
from .history.views import (
    BatchOperationRevertView,
    GlobalHistoryListView,
    GlobalHistoryRestoreView,
    ImportUndoPreviewView,
    ProjectHistoryListView,
    ProjectHistoryRestorePreviewView,
    ProjectHistoryRestoreView,
)
from .mcp.urls import mcp_api_urlpatterns
from .notes.views import (
    MediaFileUploadView,
    NoteAttachmentDeleteView,
    NoteAttachmentListCreateView,
    NoteAttachmentRestoreView,
)
from .planning.crop_loss_views import CropLossViewSet
from .planning.harvest_views import HarvestRecordViewSet
from .planning.import_views import (
    PlantingPlanImportApplyView,
    PlantingPlanImportPreviewView,
)
from .planning.views import (
    PlantingPlanViewSet,
    TaskViewSet,
    YieldCalendarListView,
    YieldComparisonView,
)
from .projects.tabular_export import ProjectTabularExportView
from .projects.views import (
    AcceptPendingProjectInvitationView,
    AcceptProjectInvitationByTokenView,
    AcceptProjectInvitationView,
    MyProjectsView,
    PendingProjectInvitationView,
    ProjectInvitationView,
    ProjectMembersView,
    ProjectSettingsView,
    ProjectSwitchView,
    ProjectViewSet,
    PublicProjectInvitationView,
    RevokeProjectInvitationView,
)
from .seasons.views import (
    SeasonPatternPreviewView,
    SeasonPatternView,
    SeasonSetupApplyView,
    SeasonSetupStatusView,
    SeasonViewSet,
)
from .structure.views import (
    BedLayoutByLocationView,
    BedViewSet,
    FieldViewSet,
    LocationViewSet,
)

router = DefaultRouter()
router.register(r'locations', LocationViewSet)
router.register(r'suppliers', SupplierViewSet)
router.register(r'fields', FieldViewSet)
router.register(r'beds', BedViewSet)
router.register(
    r'parcel-rotation-groups', ParcelRotationGroupViewSet, basename='parcel-rotation-group',
)
router.register(r'crops', CropViewSet)
router.register(r'crop-supplier-data', CropSupplierDataViewSet)
router.register(r'crop-companions', CropCompanionViewSet)
router.register(r'public-crops', PublicCropViewSet, basename='public-crops')
router.register(r'seed-packages', SeedPackageViewSet)
router.register(r'planting-plans', PlantingPlanViewSet)
router.register(r'harvests', HarvestRecordViewSet)
router.register(r'crop-losses', CropLossViewSet)
router.register(r'seasons', SeasonViewSet)
router.register(r'tasks', TaskViewSet)
router.register(r'crop-task-templates', CropTaskTemplateViewSet)
router.register(r'projects', ProjectViewSet, basename='projects')
router.register(r'api-tokens', ProjectApiTokenViewSet, basename='api-tokens')

# Moderator crop species changes (#2762), routed ahead of `public-crops/<pk>/`.
species_change_router = SimpleRouter()
species_change_router.register(
    r'species-changes', CropSpeciesChangeViewSet, basename='crop-species-changes',
)

# Deprecated pre-"Crop" spellings of the renamed endpoints, kept so clients that
# predate the rename keep working: a browser still running the old JS bundle
# across a deploy, and external agents whose integrations we do not control.
# A `SimpleRouter` (no API-root view) keeps them out of the browsable API index
# so only the current names are discoverable. Remove once those clients are
# gone; nothing in this repo calls them.
legacy_router = SimpleRouter()
legacy_router.register(r'cultures', CropViewSet, basename='legacy-cultures')
legacy_router.register(
    r'culture-supplier-data', CropSupplierDataViewSet, basename='legacy-culture-supplier-data'
)
legacy_router.register(r'public-cultures', PublicCropViewSet, basename='legacy-public-cultures')

urlpatterns = [
    path('version/', VersionView.as_view(), name='api-version'),
    path(
        'deploy-announcement/',
        DeployAnnouncementView.as_view(),
        name='deploy-announcement',
    ),
    path('feedback/', FeedbackView.as_view(), name='feedback'),
    path('crops/bulk-delete/', BulkCropDeletionView.as_view(), name='crop-bulk-delete'),
    path(
        'crops/bulk-delete/preview/',
        BulkCropDeletionPreviewView.as_view(),
        name='crop-bulk-delete-preview',
    ),
    path('crops/bulk-delete/undo/', BulkCropRecoveryView.as_view(), name='crop-bulk-delete-undo'),
    path(
        'crops/bulk-library-update/',
        BulkCropLibraryUpdateApplyView.as_view(),
        name='crop-bulk-library-update',
    ),
    path(
        'crops/bulk-library-update/preview/',
        BulkCropLibraryUpdatePreviewView.as_view(),
        name='crop-bulk-library-update-preview',
    ),
    path(
        'crops/library-species-review/',
        CropSpeciesReviewView.as_view(),
        name='crop-library-species-review',
    ),
    path(
        'crops/library-species-review/option/',
        CropSpeciesReviewOptionView.as_view(),
        name='crop-library-species-review-option',
    ),
    path(
        'crops/library-species-review/apply/',
        CropSpeciesReviewApplyView.as_view(),
        name='crop-library-species-review-apply',
    ),
    path('public-crops/', include(species_change_router.urls)),
    path(
        'public-crops/moderation-queue/',
        PublicCropModerationQueueViewSet.as_view({'get': 'list'}),
        name='public-crop-moderation-queue-list',
    ),
    path(
        'public-crops/moderation-queue/<int:pk>/',
        PublicCropModerationQueueViewSet.as_view({'get': 'retrieve'}),
        name='public-crop-moderation-queue-detail',
    ),
    # AI clients' suggested decisions, with the second moderator opt-in (#2751).
    path(
        'public-crops/moderation-queue/<int:pk>/suggestion/',
        PublicCropModerationSuggestionView.as_view(),
        name='public-crop-moderation-suggestion',
    ),
    # Moderator-only, session-only (#2419).
    path(
        'public-crops/live-contributions/',
        LiveContributionViewSet.as_view({'get': 'list'}),
        name='public-crop-live-contributions-list',
    ),
    path(
        'public-crops/live-contributions/mark-seen/',
        LiveContributionViewSet.as_view({'post': 'mark_seen'}),
        name='public-crop-live-contributions-mark-seen',
    ),
    path(
        'public-crops/live-contributions/<int:pk>/revert-preview/',
        LiveContributionViewSet.as_view({'get': 'revert_preview'}),
        name='public-crop-live-contributions-revert-preview',
    ),
    path(
        'public-crops/live-contributions/<int:pk>/revert/',
        LiveContributionViewSet.as_view({'post': 'revert'}),
        name='public-crop-live-contributions-revert',
    ),
    path(
        'public-crops/contribution-stats/',
        ContributionStatsView.as_view(),
        name='public-crop-contribution-stats',
    ),
    path(
        'public-crops/contribution-policy/',
        ContributionPolicyView.as_view(),
        name='public-crop-contribution-policy',
    ),
    path(
        'public-crops/contributor-trust/',
        ContributorTrustListView.as_view(),
        name='public-crop-contributor-trust-list',
    ),
    path(
        'public-crops/contributor-trust/<int:user_id>/',
        ContributorTrustDetailView.as_view(),
        name='public-crop-contributor-trust-detail',
    ),
    path(
        'public-crops/my-contributions/',
        MyContributionsViewSet.as_view({'get': 'list'}),
        name='public-crop-my-contributions-list',
    ),
    path(
        'public-crops/my-contributions/<int:pk>/',
        MyContributionsViewSet.as_view({'get': 'retrieve'}),
        name='public-crop-my-contributions-detail',
    ),
    path(
        'public-crops/my-contributions/<int:pk>/withdraw/',
        MyContributionsViewSet.as_view({'post': 'withdraw'}),
        name='public-crop-my-contributions-withdraw',
    ),
    # Private messages on a contribution, session-only (#2753).
    path(
        'public-crops/my-contributions/<int:pk>/messages/',
        ContributorMessagesViewSet.as_view({'get': 'thread', 'post': 'thread'}),
        name='public-crop-my-contribution-messages',
    ),
    path(
        'public-crops/contribution-messages/<int:pk>/',
        ModeratorMessagesViewSet.as_view({'get': 'thread', 'post': 'thread'}),
        name='public-crop-contribution-messages',
    ),
    path(
        'public-crops/contribution-messages/<int:pk>/mark-done/',
        ModeratorMessagesViewSet.as_view({'post': 'mark_done'}),
        name='public-crop-contribution-messages-mark-done',
    ),
    # Internal moderator-only notes on a contribution, session-only (#3166).
    path(
        'public-crops/contribution-notes/<int:pk>/',
        ModeratorInternalNotesViewSet.as_view({'get': 'notes', 'post': 'notes'}),
        name='public-crop-contribution-notes',
    ),
    path(
        'public-crops/contribution-notes/<int:pk>/<int:note_id>/',
        ModeratorInternalNotesViewSet.as_view({'delete': 'destroy_note'}),
        name='public-crop-contribution-note-detail',
    ),
    path(
        'public-crops/project-contributions/',
        ProjectContributionsViewSet.as_view({'get': 'list'}),
        name='public-crop-project-contributions-list',
    ),
    path(
        'public-crops/project-contributions/<int:pk>/',
        ProjectContributionsViewSet.as_view({'get': 'retrieve'}),
        name='public-crop-project-contributions-detail',
    ),
    # Agent API: OpenAPI description plus the two-step crop import.
    # Registered before the router so the fixed `preview/` segment is not
    # swallowed by the draft-id route.
    *mcp_api_urlpatterns,
    path('agent/context/', AgentContextView.as_view(), name='agent-context'),
    path('agent/projects/', AgentProjectsView.as_view(), name='agent-projects'),
    path('project-settings/', ProjectSettingsView.as_view(), name='project-settings'),
    path('agent/openapi.json', AgentOpenApiSchemaView.as_view(), name='agent-openapi-schema'),
    path('crop-imports/preview/', CropImportPreviewView.as_view(), name='crop-import-preview'),
    path('crop-imports/<uuid:draft_id>/', CropImportDraftView.as_view(), name='crop-import-draft'),
    path('crop-imports/<uuid:draft_id>/apply/', CropImportApplyView.as_view(), name='crop-import-apply'),
    # Deprecated aliases (see `legacy_router`). An import draft created before
    # the rename is still applicable after it — migration 0100 rewrites the
    # stored preview payload — so the path that applies it has to survive too.
    path('culture-imports/preview/', CropImportPreviewView.as_view(), name='legacy-crop-import-preview'),
    path('culture-imports/<uuid:draft_id>/', CropImportDraftView.as_view(), name='legacy-crop-import-draft'),
    path('culture-imports/<uuid:draft_id>/apply/', CropImportApplyView.as_view(), name='legacy-crop-import-apply'),
    path('history/project/', ProjectHistoryListView.as_view(), name='project-history-list'),
    path('history/project/restore/', ProjectHistoryRestoreView.as_view(), name='project-history-restore'),
    path(
        'history/project/restore-preview/',
        ProjectHistoryRestorePreviewView.as_view(),
        name='project-history-restore-preview',
    ),
    path('history/batch/<int:batch_id>/revert/', BatchOperationRevertView.as_view(), name='batch-operation-revert'),
    path(
        'history/batch/<int:batch_id>/undo-preview/',
        ImportUndoPreviewView.as_view(), name='import-undo-preview',
    ),
    path('history/global/', GlobalHistoryListView.as_view(), name='global-history-list'),
    path('history/global/restore/', GlobalHistoryRestoreView.as_view(), name='global-history-restore'),
    path('media-files/upload/', MediaFileUploadView.as_view(), name='media-file-upload'),
    path('notes/<int:note_id>/attachments/', NoteAttachmentListCreateView.as_view(), name='note-attachments'),
    path('attachments/<int:attachment_id>/', NoteAttachmentDeleteView.as_view(), name='note-attachment-delete'),
    path(
        'attachments/<int:attachment_id>/restore/',
        NoteAttachmentRestoreView.as_view(), name='note-attachment-restore',
    ),
    path('seed-demand/', SeedDemandListView.as_view(), name='seed-demand-list'),
    path('young-plant-demand/', YoungPlantDemandListView.as_view(), name='young-plant-demand-list'),
    path('yield-calendar/', YieldCalendarListView.as_view(), name='yield-calendar-list'),
    path('yield-calendar/comparison/', YieldComparisonView.as_view(), name='yield-comparison'),
    path('season-pattern/', SeasonPatternView.as_view(), name='season-pattern'),
    path('season-pattern/preview/', SeasonPatternPreviewView.as_view(), name='season-pattern-preview'),
    path('season-setup/status/', SeasonSetupStatusView.as_view(), name='season-setup-status'),
    path('season-setup/apply/', SeasonSetupApplyView.as_view(), name='season-setup-apply'),
    path('locations/<int:location_id>/layouts/', BedLayoutByLocationView.as_view(), name='location-layouts'),
    path(
        'growing-area-geometry/', GrowingAreaGeometryView.as_view(),
        name='growing-area-geometry',
    ),
    path(
        'growing-area-geometry/timeline/', GrowingAreaGeometryTimelineView.as_view(),
        name='growing-area-geometry-timeline',
    ),
    path(
        'growing-area-geometry/preview/', GrowingAreaGeometryPreviewView.as_view(),
        name='growing-area-geometry-preview',
    ),
    path(
        'growing-area-geometry/confirm/', GrowingAreaGeometryConfirmView.as_view(),
        name='growing-area-geometry-confirm',
    ),
    path(
        'growing-area-geometry/reset-beds/', ParcelBedLengthResetView.as_view(),
        name='growing-area-geometry-reset-beds',
    ),
    path(
        'growing-area-removal/preview/', GrowingAreaRemovalPreviewView.as_view(),
        name='growing-area-removal-preview',
    ),
    path(
        'growing-area-removal/confirm/', GrowingAreaRemovalConfirmView.as_view(),
        name='growing-area-removal-confirm',
    ),
    path(
        'growing-area-removal/confirm-group/', MixedAreaRemovalConfirmView.as_view(),
        name='growing-area-removal-confirm-group',
    ),
    path(
        'growing-area-imports/preview/', GrowingAreaImportPreviewView.as_view(),
        name='growing-area-import-preview',
    ),
    path(
        'growing-area-imports/apply/', GrowingAreaImportApplyView.as_view(),
        name='growing-area-import-apply',
    ),
    path(
        'planting-plan-imports/preview/', PlantingPlanImportPreviewView.as_view(),
        name='planting-plan-import-preview',
    ),
    path(
        'planting-plan-imports/apply/', PlantingPlanImportApplyView.as_view(),
        name='planting-plan-import-apply',
    ),
    path(
        'project-tabular-export/', ProjectTabularExportView.as_view(),
        name='project-tabular-export',
    ),
    path('projects-bootstrap/', MyProjectsView.as_view(), name='projects-bootstrap'),
    path('projects-switch/', ProjectSwitchView.as_view(), name='projects-switch'),
    path('projects/<int:project_id>/members/', ProjectMembersView.as_view(), name='project-members'),
    path('projects/<int:project_id>/invitations/', ProjectInvitationView.as_view(), name='project-invitations'),
    path('projects/<int:project_id>/invitations/<int:invitation_id>/revoke/', RevokeProjectInvitationView.as_view(), name='project-invitations-revoke'),
    path('invitations/accept/', AcceptProjectInvitationView.as_view(), name='invitations-accept'),
    path('project-invitations/accept/', AcceptProjectInvitationView.as_view(), name='project-invitations-accept'),
    path('project-invitations/pending/', PendingProjectInvitationView.as_view(), name='project-invitations-pending'),
    path('project-invitations/pending/accept/', AcceptPendingProjectInvitationView.as_view(), name='project-invitations-pending-accept'),
    path('project-invitations/<str:token>/accept/', AcceptProjectInvitationByTokenView.as_view(), name='project-invitations-token-accept'),
    path('project-invitations/<str:token>/', PublicProjectInvitationView.as_view(), name='project-invitations-public'),
    path('', include(router.urls)),
    path('', include(legacy_router.urls)),
]
