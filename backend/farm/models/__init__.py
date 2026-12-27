"""Farm domain models, organized into per-domain modules.

All models and shared helpers are re-exported here so ``from farm.models
import X`` keeps working unchanged. The two upload-path callables stay
defined in this module (not a submodule) so migrations that serialized them
as ``farm.models.<name>`` remain valid without a schema change.
"""

import uuid

from django.utils import timezone


def note_attachment_upload_path(instance: 'NoteAttachment', filename: str) -> str:
    """Build a deterministic storage path for note attachments."""
    extension = (filename.rsplit('.', 1)[-1].lower() if '.' in filename else 'bin')
    return f"notes/{instance.planting_plan_id}/{uuid.uuid4().hex}.{extension}"


def crop_media_upload_path(instance: 'MediaFile', filename: str) -> str:
    """Build unique storage path for crop files."""
    extension = (filename.rsplit('.', 1)[-1].lower() if '.' in filename else 'bin')
    return f"crop-media/{timezone.now().strftime('%Y/%m')}/{uuid.uuid4().hex}.{extension}"


from .agent_api import (  # noqa: E402
    API_TOKEN_PREFIX,
    CropImportDraft,
    ProjectApiToken,
)
from .base import TimestampedModel  # noqa: E402
from .crop_losses import CropLoss  # noqa: E402
from .crops import (  # noqa: E402
    ActiveCropManager,
    Crop,
    CropCompanion,
    CropGrowingMethod,
    CropSpeciesChange,
    CropSpeciesChangeEntry,
    CropSupplierData,
    CropTimingWindow,
    PublicCrop,
    PublicCropChangePackage,
    PublicCropChangeProposal,
    PublicCropChangeProposalInternalNote,
    PublicCropChangeProposalMessage,
    PublicCropDiscussionComment,
    PublicCropDiscussionTopic,
    PublicCropModerationSuggestion,
    PublicCropModerationSuggestionOutcome,
    PublicCropReport,
    PublicCropRevision,
    PublicCropSpeciesRelinkRequest,
    PublicCropStatusEvent,
    PublicCropTradeName,
    PublicCropTradeNameEvent,
    PublicCropTranslation,
    SeedPackage,
    Supplier,
    format_crop_display_name,
    is_supplier_domain,
)
from .feedback import Feedback  # noqa: E402
from .geometry import GrowingAreaGeometryVersion  # noqa: E402
from .harvests import HarvestAllocation, HarvestRecord  # noqa: E402
from .history import (  # noqa: E402
    BatchOperation,
    CropRevision,
    EntityRevision,
    ProjectRevision,
)
from .mcp import (  # noqa: E402
    MCP_OAUTH_ACCESS_TOKEN_PREFIX,
    MCP_OAUTH_AUTH_CODE_PREFIX,
    MCP_OAUTH_CLIENT_ID_PREFIX,
    MCP_OAUTH_REFRESH_TOKEN_PREFIX,
    McpOAuthAccessToken,
    McpOAuthAuthorizationCode,
    McpOAuthClient,
    McpOAuthGrant,
    McpOAuthGrantProject,
    McpOAuthRefreshToken,
    McpProjectNotSelected,
    hash_mcp_token,
)
from .notes import NoteAttachment  # noqa: E402
from .planning import CropTaskTemplate, PlantingPlan, Task  # noqa: E402
from .projects import (  # noqa: E402
    MediaFile,
    Project,
    ProjectInvitation,
    ProjectMembership,
    RetainedUpload,
)
from .seasons import ActiveSeasonManager, Season, SeasonPattern  # noqa: E402
from .structure import (  # noqa: E402
    Bed,
    BedLayout,
    Field,
    FieldLayout,
    Location,
    ParcelRotationGroup,
    ParcelRotationMember,
)
from .usage import (  # noqa: E402
    CountedActionOperation,
    CropLibraryUsageDay,
    ProjectActionDay,
    ProjectActiveUserDay,
    ProjectChangeDay,
)

__all__ = [
    'API_TOKEN_PREFIX',
    'ActiveCropManager',
    'ActiveSeasonManager',
    'BatchOperation',
    'Bed',
    'BedLayout',
    'CountedActionOperation',
    'Crop',
    'CropCompanion',
    'CropImportDraft',
    'CropLibraryUsageDay',
    'CropLoss',
    'CropRevision',
    'CropSpeciesChange',
    'CropSpeciesChangeEntry',
    'CropSupplierData',
    'CropGrowingMethod',
    'CropTimingWindow',
    'CropTaskTemplate',
    'EntityRevision',
    'Feedback',
    'Field',
    'FieldLayout',
    'GrowingAreaGeometryVersion',
    'HarvestAllocation',
    'HarvestRecord',
    'Location',
    'MCP_OAUTH_ACCESS_TOKEN_PREFIX',
    'MCP_OAUTH_AUTH_CODE_PREFIX',
    'MCP_OAUTH_CLIENT_ID_PREFIX',
    'MCP_OAUTH_REFRESH_TOKEN_PREFIX',
    'McpOAuthAccessToken',
    'McpOAuthAuthorizationCode',
    'McpOAuthClient',
    'McpOAuthGrant',
    'McpOAuthGrantProject',
    'McpOAuthRefreshToken',
    'McpProjectNotSelected',
    'MediaFile',
    'NoteAttachment',
    'ParcelRotationGroup',
    'ParcelRotationMember',
    'PlantingPlan',
    'Project',
    'ProjectActionDay',
    'ProjectActiveUserDay',
    'ProjectChangeDay',
    'ProjectApiToken',
    'ProjectInvitation',
    'ProjectMembership',
    'ProjectRevision',
    'RetainedUpload',
    'PublicCrop',
    'PublicCropChangePackage',
    'PublicCropChangeProposal',
    'PublicCropChangeProposalInternalNote',
    'PublicCropChangeProposalMessage',
    'PublicCropDiscussionComment',
    'PublicCropDiscussionTopic',
    'PublicCropModerationSuggestion',
    'PublicCropModerationSuggestionOutcome',
    'PublicCropReport',
    'PublicCropRevision',
    'PublicCropSpeciesRelinkRequest',
    'PublicCropStatusEvent',
    'PublicCropTradeName',
    'PublicCropTradeNameEvent',
    'PublicCropTranslation',
    'Season',
    'SeasonPattern',
    'SeedPackage',
    'Supplier',
    'Task',
    'TimestampedModel',
    'crop_media_upload_path',
    'format_crop_display_name',
    'hash_mcp_token',
    'is_supplier_domain',
    'note_attachment_upload_path',
]
