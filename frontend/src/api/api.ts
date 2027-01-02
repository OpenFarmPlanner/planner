import type { CompanionPairPlan, StagedPlantHealthMapping } from './types';
import http from './httpClient';
import type { UnitSystem } from '../utils/measurementConversion';
import { getCurrentUiLanguage } from '../i18n';
import type {
  Task,
  TaskStatus,
  TaskWritePayload,
  ApiToken,
  ApiTokenCreatePayload,
  ApiTokenCreated,
  McpOAuthAuthorizeContext,
  McpOAuthAuthorizeDecisionPayload,
  McpOAuthAuthorizeDecisionResponse,
  McpOAuthConnection,
  McpOAuthConnectionUpdatePayload,
  BulkBedCreatePayload,
  AreaRemovalPreview,
  AreaRemovalReceipt,
  BedLengthChange,
  GrowingAreaKind,
  GrowingAreaImportAreaInput,
  GrowingAreaImportPreviewResponse,
  GrowingAreaImportApplyResponse,
  GraphicMeasurementUpdate,
  GeometryChangePreview,
  GeometryChangeRequest,
  CropLibraryToken,
  CropLibraryTokenCreatePayload,
  CropLibraryTokenCreated,
  FieldDuplicatePayload,
  FieldDuplicateResponse,
  AppNotification,
  DeployAnnouncementPayload,
  NotificationListResponse,
  Crop,
  CropColorResetEntry,
  CropGrowingMethod,
  CropLoss,
  CropLossWrite,
  CropDeletePreview,
  CropBulkDeletePreview,
  CropBulkDeleteResult,
  CropBulkDeleteSelection,
  CropBulkLibraryUpdateApplyPayload,
  CropBulkLibraryUpdatePreview,
  CropBulkLibraryUpdateResult,
  CropSpeciesReview,
  CropSpeciesReviewApplyPayload,
  CropSpeciesReviewOption,
  CropSpeciesReviewResult,
  CropBulkLibraryUpdateSelection,
  Location,
  LocationPathSpacing,
  Field,
  Bed,
  PlantingPlan,
  HarvestActualDateResult,
  HarvestActualDateUpdate,
  HarvestWindowUpdate,
  SeasonalHarvestPeriod,
  HarvestPlanSuggestion,
  HarvestRecord,
  HarvestTotals,
  HarvestWrite,
  PaginatedResponse,
  Supplier,
  SeedDemand,
  YoungPlantDemand,
  YieldCalendarForecast,
  YieldForecastQuery,
  YieldComparison,
  YieldComparisonFilterOptions,
  YieldComparisonFilters,
  YieldCalendarWeek,
  NoteAttachment,
  CropHistoryEntry,
  ImportUndoPreview,
  ProjectRestorePreview,
  CropDuplicateCheckResponse,
  CropPublicSyncPreview,
  CropPublicSyncRequest,
  CropPublicSyncResponse,
  CropPublicUpdate,
  SeedRateConstraintsResponse,
  ImportPublicCropResponse,
  MediaFileRef,
  PublicCrop,
  PublicCropFieldProvenanceUpdate,
  CropLibraryContributionDetail,
  CropLibraryContributionsListResponse,
  ContributorTrustDetail,
  ContributorTrustLevel,
  ContributorTrustSummary,
  CropLibraryContributionStats,
  DirectPublicationSwitch,
  LiveContribution,
  LiveContributionFilters,
  LiveContributionRevertPreview,
  CropSpeciesChange,
  CropSpeciesChangeMapping,
  CropSpeciesChangePreview,
  CropSpeciesChangeStatus,
  CropSpeciesChangeType,
  LiveContributionRevertResponse,
  CropLibraryContributionStatusFilter,
  ContributionInternalNotesPayload,
  ContributorMessageThread,
  ModeratorMessageThread,
  PublicCropChangePackage,
  PublicCropChangeProposal,
  PublicCropChangeProposalQueuePage,
  PublicCropChangeProposalQueueStatus,
  PublicCropChangeProposalApprovalResponse,
  PublicCropChangeProposalRejectionResponse,
  PublicCropChangeProposalUndoApprovalPayload,
  PublicCropChangeProposalReviewedState,
  PublicCropChangeProposalUndoRejectionPayload,
  PublicCropProposalGroupDecision,
  PublicCropProposalReview,
  PublicCropBulkApprovalItem,
  PublicCropBulkApprovalPreview,
  PublicCropBulkApprovalResult,
  PublicCropModerationSuggestionEvaluation,
  PublicCropDiscussionComment,
  PublicCropDiscussionTopic,
  PublicCropMatchResponse,
  PublicCropRemovalReason,
  PublicCropRevision,
  PublicCropSpeciesRelinkResponse,
  PublicCropDuplicateCandidate,
  PublicCropTranslations,
  CropSpecies,
  SharedScientificNameReview,
  CropSpeciesTranslation,
  PlantFamily,
  PublicLibraryModeratorInvitation,
  PublicLibraryModeratorOverview,
  PublicLibraryModeratorProfile,
  PublicLibraryModeratorRequest,
  PublicLibraryModeratorRequestMine,
  PublicLibraryModeratorRoleEvent,
  PublicLibraryModeratorTeam,
  PublishPublicCropPreview,
  PublishPublicCropResponse,
  CoPublishedVariety,
  VarietyParentPublicationDecision,
  RemainingAreaResponse,
  BedLayoutEntry,
  FieldLayoutEntry,
  LocationLayoutsResponse,
  LocationLayoutsPayload,
  GraphicAreaMovePayload,
  LocationBoundaryOrigin,
  CompanionImportPreview,
  CropImportApplyResult,
  CropImportIdentity,
  CompanionReplaceItem,
  CropCompanion,
  CropSupplierData,
  CropSupplierDataInput,
  SupplierDeleteResponse,
  SupplierDeleteUsage,
  SupplierDeleteUndoPayload,
  SupplierRestoreUnlinkedDeleteResponse,
  SupplierUnlinkDeleteResponse,
  Season,
  SeasonPattern,
  SeasonPatternPreviewResponse,
  SeasonCreationOptions,
  SeasonCreationCopyTarget,
  SeasonCreateTransitionResponse,
  SeasonTransitionPeriods,
  ParcelRotationConfiguration,
  ParcelRotationConfirmation,
  ParcelRotationGroup,
  SeasonDueSuggestion,
  SeasonCopyFromResponse,
  SeasonCopyPreview,
  SeasonCopyRotationMode,
  SeasonSetupStatus,
  SeasonSetupApplyResponse,
  RotationCheckResponse,
  RotationQueryParams,
  TimingWindowFinding,
  BedSuggestionsResponse,
  PlantingPlanImportRowInput,
  PlantingPlanImportResolutions,
  PlantingPlanImportPreviewResponse,
  PlantingPlanImportApplyResponse,
} from './types';

const seasonRequestConfig = (season?: number | null) => (
  season === undefined ? undefined : { headers: { 'X-Season-Id': season } }
);

export async function fetchAllPaginated<T>(
  initialPath: string,
  signal?: AbortSignal,
  sourceSeason?: number | null,
  expectedProjectId?: number,
): Promise<PaginatedResponse<T>> {
  const results: T[] = [];
  const [basePath] = initialPath.split('?');
  const initialSeparator = initialPath.includes('?') ? '&' : '?';
  let nextPath: string | null = `${initialPath}${initialSeparator}page_size=1000`;
  let count = 0;

  while (nextPath) {
    const response: { data: PaginatedResponse<T> } = signal || sourceSeason !== undefined || expectedProjectId !== undefined
      ? await http.get<PaginatedResponse<T>>(nextPath, { signal, expectedProjectId, ...seasonRequestConfig(sourceSeason) })
      : await http.get<PaginatedResponse<T>>(nextPath);
    results.push(...response.data.results);
    count = response.data.count;
    // DRF returns an absolute URL for `next`, built from the backend's own host.
    // Following it directly would bypass the frontend's dev proxy (and drop
    // same-origin cookies), so only the query string is reused against the
    // original relative path.
    // The `next` query string carries every filter, so it replaces the
    // initial path's own query instead of being appended to it.
    const next = response.data.next;
    nextPath = next ? `${basePath}?${new URL(next, window.location.origin).searchParams.toString()}` : null;
  }

  return {
    count,
    next: null,
    previous: null,
    results,
  };
}

/** `path` with the given filters as its query string; empty ones are left out. */
const withQuery = (path: string, params: object = {}): string => {
  const query = new URLSearchParams(
    Object.entries(params)
      .filter(([, value]) => value !== undefined && value !== '')
      .map(([key, value]) => [key, String(value)]),
  ).toString();
  return query ? `${path}?${query}` : path;
};

const getActiveProjectId = (): number | null => {
  if (typeof window === 'undefined') {
    return null;
  }
  const rawValue = window.localStorage.getItem('activeProjectId');
  if (!rawValue) {
    return null;
  }
  const parsedValue = Number(rawValue);
  return Number.isFinite(parsedValue) && parsedValue > 0 ? parsedValue : null;
};

const withActiveProject = <T extends object>(data: T): T | (T & { project: number }) => {
  const payload = data as T & { project?: unknown };
  if (typeof payload.project === 'number' && payload.project > 0) {
    return data;
  }
  const activeProjectId = getActiveProjectId();
  if (!activeProjectId) {
    return data;
  }
  return { ...data, project: activeProjectId };
};

export const cropAPI = {
  list: (url = '/crops/') => http.get<PaginatedResponse<Crop>>(url),
  listAll: (signal?: AbortSignal, expectedProjectId?: number) => fetchAllPaginated<Crop>('/crops/', signal, undefined, expectedProjectId),
  get: (id: number) => http.get<Crop>(`/crops/${id}/`),
  duplicateCheck: (params: { name: string; variety: string; exclude_id?: number }, signal?: AbortSignal) =>
    http.get<CropDuplicateCheckResponse>('/crops/duplicate-check/', { params, signal }),
  seedRateConstraints: () => http.get<SeedRateConstraintsResponse>('/crops/seed-rate-constraints/'),
  create: (data: Crop) => http.post<Crop>('/crops/', withActiveProject(data)),
  update: (id: number, data: Crop) => http.put<Crop>(`/crops/${id}/`, withActiveProject(data)),
  mapPlantHealth: (id: number, data: { expected_updated_at: string; mappings: Array<{ local_name: string; catalogue_identity: string }> }) =>
    http.post<Crop>(`/crops/${id}/plant-health/mappings/`, data),
  updateSupplierData: (id: number, rows: CropSupplierDataInput[]) =>
    http.patch<Crop>(`/crops/${id}/`, { supplier_data_input: rows }),
  updateGrowingMethods: (id: number, methods: CropGrowingMethod[]) =>
    http.patch<Crop>(`/crops/${id}/`, { growing_methods: methods }),
  deletePreview: (id: number) => http.get<CropDeletePreview>(`/crops/${id}/delete-preview/`),
  bulkDeletePreview: (selection: CropBulkDeleteSelection, signal: AbortSignal) =>
    http.post<CropBulkDeletePreview>('/crops/bulk-delete/preview/', selection, { signal }),
  bulkDelete: (payload: CropBulkDeleteSelection & {
    request_id: string; preview_token: string; confirm_all: boolean;
  }) => http.post<CropBulkDeleteResult>('/crops/bulk-delete/', payload),
  recoverBulkDelete: (expected_project_id: number, batch_id: number) =>
    http.post<{ restored_count: number }>('/crops/bulk-delete/undo/', { expected_project_id, batch_id }),
  bulkLibraryUpdatePreview: (selection: CropBulkLibraryUpdateSelection, signal?: AbortSignal) =>
    http.post<CropBulkLibraryUpdatePreview>('/crops/bulk-library-update/preview/', selection, { signal }),
  bulkLibraryUpdate: (payload: CropBulkLibraryUpdateApplyPayload) =>
    http.post<CropBulkLibraryUpdateResult>('/crops/bulk-library-update/', payload),
  speciesReview: () => http.get<CropSpeciesReview>('/crops/library-species-review/'),
  speciesReviewOption: (crop_id: number, species_id: number) =>
    http.get<CropSpeciesReviewOption>('/crops/library-species-review/option/', { params: { crop_id, species_id } }),
  applySpeciesReview: (payload: CropSpeciesReviewApplyPayload) =>
    http.post<CropSpeciesReviewResult>('/crops/library-species-review/apply/', payload),
  resetVarietyColors: (expected_project_id: number, crops: CropColorResetEntry[]) =>
    http.post<{ updated_count: number; undo_token: string | null }>('/crops/reset-colors/', { expected_project_id, crops }),
  undoVarietyColorReset: (expected_project_id: number, undo_token: string) =>
    http.post<{ updated_count: number }>('/crops/undo-color-reset/', { expected_project_id, undo_token }),
  delete: (id: number, options?: { previewToken?: string; expectedCropIds?: number[] }) => {
    const params: Record<string, string> = {};
    if (options?.previewToken) {
      params.preview_token = options.previewToken;
    } else if (options?.expectedCropIds?.length) {
      params.expected_crop_ids = options.expectedCropIds.join(',');
    }
    return Object.keys(params).length > 0
      ? http.delete(`/crops/${id}/`, { params })
      : http.delete(`/crops/${id}/`);
  },
  history: (id: number) => http.get<CropHistoryEntry[]>(`/crops/${id}/history/`),
  restore: (id: number, history_id: number) => http.post<Crop>(`/crops/${id}/restore/`, { history_id }),
  undelete: (id: number) => http.post<Crop>(`/crops/${id}/undelete/`, {}),
  globalHistory: () => http.get<CropHistoryEntry[]>('/history/global/'),
  globalRestore: (history_id: number) => http.post<Crop>('/history/global/restore/', { history_id }),
  projectHistory: () => http.get<CropHistoryEntry[]>('/history/project/'),
  projectRestorePreview: (history_id: number, signal: AbortSignal) =>
    http.get<ProjectRestorePreview>('/history/project/restore-preview/', { params: { history_id }, signal }),
  projectRestore: (history_id: number, preview_token?: string) =>
    http.post<{ detail: string }>('/history/project/restore/', { history_id, preview_token }),
  // An import undo also needs the crops of its preview's warnings confirmed (#2904).
  revertBatch: (batch_id: number, confirmedInheritanceCropIds: number[] = []) =>
    http.post<{ detail: string; batch_id?: number }>(
      `/history/batch/${batch_id}/revert/`,
      confirmedInheritanceCropIds.length ? { confirmed_inheritance_crop_ids: confirmedInheritanceCropIds } : {},
    ),
  importUndoPreview: (batchId: number) => http.post<ImportUndoPreview>(`/history/batch/${batchId}/undo-preview/`, {}),
  // Legacy import flow split into preview/apply endpoints.
  importPreview: (
    data: Record<string, unknown>[], companionNoteLanguage?: string, knownCropNames?: string[],
    expectedProjectId?: number, priorCompanionPlan?: CompanionPairPlan,
  ) => http.post<{
    results: Array<{
      index: number;
      status: 'create' | 'update_candidate' | 'duplicate';
      duplicate_of_index?: number;
      matched_crop_id?: number;
      diff?: Array<{ field: string; current: unknown; new: unknown }>;
      has_uncompared_fields?: boolean;
      import_data: Record<string, unknown>;
      normalized_identity?: CropImportIdentity | null;
      error?: string;
      error_code?: string;
      /** Only for rows naming neighbours: the names that would stay free text. */
      companions?: CompanionImportPreview;
    }>;
    companion_plan?: CompanionPairPlan;
    /** How many crops the project can still take before its ceiling. */
    crop_capacity?: { limit: number; available: number };
  }>('/crops/import/preview/', knownCropNames || expectedProjectId !== undefined || priorCompanionPlan ? {
    items: data, ...(knownCropNames ? { known_crop_names: knownCropNames } : {}),
    ...(expectedProjectId !== undefined ? { expected_project_id: expectedProjectId } : {}),
    ...(priorCompanionPlan ? { prior_companion_plan: priorCompanionPlan } : {}),
  } : data,
    { params: companionNoteLanguage ? { companion_note_language: companionNoteLanguage } : undefined }),
  importApply: (data: {
    items: Record<string, unknown>[];
    confirm_updates: boolean;
    companion_note_language?: string;
    phase?: 'crops' | 'companions' | 'finalize';
    expected_project_id?: number;
    import_operation_id?: string;
  }) => http.post<CropImportApplyResult>('/crops/import/apply/', data),
  publishPreview: (id: number, params: { crop_species_id?: number | null; original_language_code?: string; publish_as_general?: boolean; plant_health_mappings?: StagedPlantHealthMapping[]; expected_updated_at?: string; field_updates?: import('./types').PublishInlineFieldUpdates }) =>
    params.plant_health_mappings?.length || (params.field_updates && Object.keys(params.field_updates).length > 0)
      ? http.post<PublishPublicCropPreview>(`/crops/${id}/publish-public/preview/`, params)
      : http.get<PublishPublicCropPreview>(`/crops/${id}/publish-public/preview/`, { params }),
  publishPublic: (id: number, data: { accepted_public_library_terms: boolean; crop_species_id?: number | null; original_language_code?: string; publish_as_general?: boolean; plant_health_mappings?: StagedPlantHealthMapping[]; expected_updated_at?: string; field_updates?: import('./types').PublishInlineFieldUpdates; variety_parent?: VarietyParentPublicationDecision; varieties?: CoPublishedVariety[]; proposed_provenance?: Record<string, import('./types').PublicCropProposedProvenance>; proposal_reason?: string }) =>
    http.post<PublishPublicCropResponse>(`/crops/${id}/publish-public/`, data),
  copyPublicCrop: (id: number, publicCropId: number, fields: string[], baseVersion: number, cropUpdatedAt?: string) =>
    http.post<Crop>(`/crops/${id}/copy-public-crop/`, {
      public_crop_id: publicCropId, pull_fields: fields, base_version: baseVersion,
      expected_updated_at: cropUpdatedAt,
    }),
  // `pullFields` (link confirmation) take the entry's values in the same
  // transaction as the link; omitted, no local value changes.
  linkPublicCrop: (id: number, publicCropId: number, pullFields?: string[], baseVersion?: number, cropUpdatedAt?: string, pinFields?: string[], contribution?: { pushFields: string[]; acceptedPublicLibraryTerms: boolean; proposedProvenance?: Record<string, import('./types').PublicCropProposedProvenance> }, healthMappings?: StagedPlantHealthMapping[]) =>
    http.post<Crop>(`/crops/${id}/link-public-crop/`, {
      public_crop_id: publicCropId,
      ...(healthMappings?.length ? { plant_health_mappings: healthMappings } : {}),
      ...(baseVersion !== undefined ? { base_version: baseVersion } : {}),
      ...(cropUpdatedAt ? { expected_updated_at: cropUpdatedAt } : {}),
      ...(pullFields ? { pull_fields: pullFields } : {}),
      ...(pinFields?.length ? { pin_fields: pinFields } : {}),
      ...(contribution?.pushFields.length ? { push_fields: contribution.pushFields } : {}),
      ...(contribution?.acceptedPublicLibraryTerms ? { accepted_public_library_terms: true } : {}),
      ...(contribution?.pushFields.length && contribution.proposedProvenance && Object.keys(contribution.proposedProvenance).length > 0
        ? { proposed_provenance: contribution.proposedProvenance } : {}),
    }),
  // Removes the sync link to somebody else's entry; values and provenance stay.
  unlinkPublicCrop: (id: number) => http.post<Crop>(`/crops/${id}/unlink-public-crop/`),
  // Field-by-field differences to an entry (linked, or a link candidate).
  publicSyncPreview: (id: number, publicCropId: number, healthMappings?: StagedPlantHealthMapping[], expectedUpdatedAt?: string) =>
    healthMappings?.length ? http.post<CropPublicSyncPreview>(`/crops/${id}/public-sync/`, { public_crop_id: publicCropId, preview_only: true, plant_health_mappings: healthMappings, expected_updated_at: expectedUpdatedAt }) : http.get<CropPublicSyncPreview>(`/crops/${id}/public-sync/`, { params: { public_crop_id: publicCropId } }),
  // Applies the per-field decision: pull fields locally, push the rest into the entry.
  publicSync: (id: number, data: CropPublicSyncRequest) =>
    http.post<CropPublicSyncResponse>(`/crops/${id}/public-sync/`, data),
  // Read-only preview of the pending library update; applying it goes through
  // publicCropAPI.importToProject(publicCropId, 'update', { targetCropId }).
  publicUpdate: (id: number) => http.get<CropPublicUpdate>(`/crops/${id}/public-update/`),
  // Records the explicit "do not take this version" decision. Nothing is copied;
  // only the notice for exactly this public version disappears.
  rejectPublicUpdate: (id: number) => http.post<Crop>(`/crops/${id}/public-update/reject/`),
};

export const notificationAPI = {
  /**
   * Newest first; the unread count rides along so the bell needs one request.
   * `is_read` narrows the rows (the dropdowns ask for unread only) while the
   * count stays account-wide; the history page pages through the same endpoint
   * unfiltered.
   */
  list: (params?: { page?: number; page_size?: number; is_read?: boolean }) =>
    http.get<NotificationListResponse>('/notifications/', { params }),
  markRead: (id: number) => http.post<AppNotification>(`/notifications/${id}/read/`),
  /** One request for every unread row of the account — exactly what the badge counts. */
  markAllRead: () => http.post<{ marked_read: number }>('/notifications/read-all/'),
};

export const deployAnnouncementAPI = {
  /** Read-only; only operators can announce a deploy (`manage.py maintenance announce`). */
  get: () => http.get<DeployAnnouncementPayload>('/deploy-announcement/'),
};

/** Moderator-editable species fields; every key is optional so a PATCH carries only what changed. */
export interface CropSpeciesPatch {
  translations?: CropSpeciesTranslation[];
  scientific_name?: string;
  eppo_code?: string;
  eppo_source_url?: string;
  is_species_group?: boolean;
}

export const cropSpeciesAPI = {
  list: (
    params?: {
      q?: string;
      include_proposed?: boolean;
      status?: CropSpecies['status'];
      page_size?: number;
      is_species_group?: boolean;
      exclude_species_groups?: boolean;
      /** Moderators only: also list species a committed merge or swap retired. */
      include_retired?: boolean;
    },
    signal?: AbortSignal,
  ) => http.get<PaginatedResponse<CropSpecies>>('/crop-species/', { params, signal }),
  /** Every page of the list, e.g. all open proposals for the moderation page. */
  listAll: (params?: { include_proposed?: boolean; status?: CropSpecies['status'] }) => (
    fetchAllPaginated<CropSpecies>(withQuery('/crop-species/', params))
  ),
  propose: (name: string, languageCode?: string) => http.post<CropSpecies>('/crop-species/', {
    name,
    ...(languageCode ? { translations: [{ language_code: languageCode, common_name: name }] } : {}),
  }),
  /**
   * `options.scientificName` replaces the proposed Latin name (only the single
   * approval dialog sends it; bulk approval keeps the proposed one). A name
   * that published species already carry is answered with a 409
   * `shared_scientific_name` only when one of its names also resembles a
   * sharing species, until `confirmSharedScientificName` is set.
   */
  approve: (
    id: number,
    reviewNote = '',
    translations?: CropSpeciesTranslation[],
    options: {
      scientificName?: string;
      confirmSharedScientificName?: boolean;
      eppoCode?: string;
      eppoSourceUrl?: string;
    } = {},
  ) => http.post<CropSpecies>(
    `/crop-species/${id}/approve/`,
    {
      review_note: reviewNote,
      ...(translations ? { translations } : {}),
      ...(options.scientificName !== undefined ? { scientific_name: options.scientificName } : {}),
      ...(options.confirmSharedScientificName ? { confirm_shared_scientific_name: true } : {}),
      ...(options.eppoCode !== undefined ? { eppo_code: options.eppoCode } : {}),
      ...(options.eppoSourceUrl !== undefined ? { eppo_source_url: options.eppoSourceUrl } : {}),
    },
  ),
  reject: (id: number, reviewNote = '') => http.post<import('./types').CropSpeciesRejectionResponse>(
    `/crop-species/${id}/reject/`,
    { review_note: reviewNote },
  ),
  undoReject: (id: number, payload: import('./types').CropSpeciesUndoRejectionPayload) => http.post<CropSpecies>(
    `/crop-species/${id}/undo-reject/`,
    payload,
  ),
  get: (id: number) => http.get<CropSpecies>(`/crop-species/${id}/`),
  // Moderator-only: synonyms and shared species metadata are curated here, so a
  // regional name never has to become a second crop species. Send only the
  // fields that changed; an omitted field stays as stored.
  // A changed Latin name that comes with a resembling name is answered with a 409
  // `shared_scientific_name` until `confirmSharedScientificName` is set.
  update: (id: number, patch: CropSpeciesPatch, options: { confirmSharedScientificName?: boolean } = {}) => http.patch<CropSpecies>(
    `/crop-species/${id}/`,
    options.confirmSharedScientificName ? { ...patch, confirm_shared_scientific_name: true } : patch,
  ),
  /** Published species sharing a Latin name, for the inline information of the approval and edit dialogs. */
  sharedScientificName: (id: number, scientificName: string, signal?: AbortSignal) => http.get<SharedScientificNameReview>(
    `/crop-species/${id}/shared-scientific-name/`,
    { params: { scientific_name: scientificName }, signal },
  ),
  unflagPreview: (id: number) => http.get<import('./types').SpeciesGroupUnflagPreview>(
    `/crop-species/${id}/unflag-preview/`,
  ),
  unflag: (id: number, split: boolean) => http.post<import('./types').SpeciesGroupUnflagResult>(
    `/crop-species/${id}/unflag/`,
    { split },
  ),
};

export const plantFamilyAPI = {
  /** The curated global plant-family list; small, unpaginated, read-only. */
  list: () => http.get<PlantFamily[]>('/plant-families/'),
};

export const publicLibraryModeratorRequestAPI = {
  mine: () => http.get<PublicLibraryModeratorRequestMine>('/public-library/moderator-requests/mine/'),
  create: (motivation: string, teamName: string, languages: string[]) =>
    http.post<PublicLibraryModeratorRequest>('/public-library/moderator-requests/', {
      motivation,
      team_name: teamName,
      languages,
    }),
  list: (params?: { status?: PublicLibraryModeratorRequest['status']; page_size?: number }) =>
    http.get<PaginatedResponse<PublicLibraryModeratorRequest>>('/public-library/moderator-requests/', { params }),
  approve: (id: number, reviewNote = '') =>
    http.post<PublicLibraryModeratorRequest>(`/public-library/moderator-requests/${id}/approve/`, { review_note: reviewNote }),
  reject: (id: number, reviewNote = '') =>
    http.post<PublicLibraryModeratorRequest>(`/public-library/moderator-requests/${id}/reject/`, { review_note: reviewNote }),
};

export const publicLibraryModeratorAPI = {
  overview: () => http.get<PublicLibraryModeratorOverview>('/public-library/moderators/'),
  team: () => http.get<PublicLibraryModeratorTeam>('/public-library/moderators/team/'),
  me: () => http.get<PublicLibraryModeratorProfile>('/public-library/moderators/me/'),
  updateMe: (teamName: string, languages: string[]) =>
    http.patch<PublicLibraryModeratorProfile>('/public-library/moderators/me/', {
      team_name: teamName,
      languages,
    }),
  remove: (userId: number) => http.post<void>(`/public-library/moderators/${userId}/remove/`, {}),
  giveUp: () => http.post<void>('/public-library/moderators/give-up/', {}),
  invite: (email: string) =>
    http.post<PublicLibraryModeratorInvitation>('/public-library/moderator-invitations/', { email }),
  withdrawInvitation: (id: number) => http.post<void>(`/public-library/moderator-invitations/${id}/withdraw/`, {}),
  acceptInvitation: (id: number, teamName: string, languages: string[]) =>
    http.post<void>(`/public-library/moderator-invitations/${id}/accept/`, {
      team_name: teamName,
      languages,
    }),
  declineInvitation: (id: number) => http.post<void>(`/public-library/moderator-invitations/${id}/decline/`, {}),
  roleEvents: (page: number) =>
    http.get<PaginatedResponse<PublicLibraryModeratorRoleEvent>>('/public-library/moderator-role-events/', { params: { page } }),
};


type PublicCropListFilters = { q?: string; name?: string; variety?: string; crop_species?: number; status?: 'removed' };

export const publicCropAPI = {
  list: (params?: PublicCropListFilters & { page_size?: number; page?: number }, signal?: AbortSignal) =>
    http.get<PaginatedResponse<PublicCrop>>('/public-crops/', { params, signal }),
  listAll: (params?: PublicCropListFilters) => (
    fetchAllPaginated<PublicCrop>(withQuery('/public-crops/', params))
  ),
  get: (id: number) => http.get<PublicCrop>(`/public-crops/${id}/`),
  update: (
    id: number,
    data: Partial<Omit<PublicCrop, 'field_provenance'>> & {
      base_version?: number;
      field_provenance?: Record<string, PublicCropFieldProvenanceUpdate | null>;
    },
  ) =>
    http.patch<PublicCrop | PublicCropChangeProposal>(`/public-crops/${id}/`, data),
  match: (params: { name: string; variety: string }, signal?: AbortSignal) =>
    http.get<PublicCropMatchResponse>('/public-crops/match/', { params, signal }),
  // `unpinFields` releases those pins of the existing copy so the update takes
  // the library value for them too; pinned fields are never overwritten otherwise.
  // `pinFields` keeps differing fields locally ("Nur lokal"), and
  // `baseVersion` refuses the update (409) when the entry moved on since the
  // dialog loaded it.
  importSelection: (id: number, data: {
    expected_project_id: number;
    decisions: import('./types').PublicCropImportDecision[];
    accepted_public_library_terms: boolean;
  }) => http.post<import('./types').PublicCropSelectionImportResult>(`/public-crops/${id}/import-selection/`, data),
  importBatch: (data: import('./types').PublicCropBatchImportRequest) =>
    http.post<import('./types').PublicCropBatchImportResult>('/public-crops/import-batch/', data),
  importPreview: (id: number) => http.get<{
    candidates: (Pick<Crop, 'id' | 'name' | 'crop_display_name' | 'variety' | 'source_public_crop'> & {
      species_match: boolean;
      match_type?: import('./types').PublicCropImportCandidateMatchType;
    })[];
  }>(`/public-crops/${id}/import-preview/`),
  importToProject: (
    id: number,
    mode?: 'update' | 'new',
    options: {
      targetCropId?: number;
      unpinFields?: string[];
      pinFields?: string[];
      baseVersion?: number;
      linkToLibrary?: boolean;
      expectedProjectId?: number;
    } = {},
  ) =>
    http.post<ImportPublicCropResponse>(`/public-crops/${id}/import/`, {
      ...(mode ? { mode } : {}),
      ...(options.targetCropId !== undefined ? { target_crop_id: options.targetCropId } : {}),
      ...(options.linkToLibrary !== undefined ? { link_to_library: options.linkToLibrary } : {}),
      ...(options.expectedProjectId !== undefined ? { expected_project_id: options.expectedProjectId } : {}),
      ...(options.unpinFields?.length ? { unpin_fields: options.unpinFields } : {}),
      ...(options.pinFields?.length ? { pin_fields: options.pinFields } : {}),
      ...(options.baseVersion !== undefined ? { base_version: options.baseVersion } : {}),
    }),
  // Contributors remove their own entry without a reason; moderators removing
  // somebody else's entry must supply a structured moderation reason.
  remove: (id: number, reason?: PublicCropRemovalReason) =>
    http.post<PublicCrop>(`/public-crops/${id}/remove/`, reason ? { reason } : {}),
  // Moderator-only: correct which crop species (and optionally variety) a
  // published entry maps to. Never touches the locked name identity — a
  // target species that is still a proposal parks the correction until it is
  // reviewed.
  relinkSpecies: (id: number, cropSpeciesId: number, options?: { variety?: string; note?: string }) =>
    http.post<PublicCropSpeciesRelinkResponse>(
      `/public-crops/${id}/relink-species/`,
      {
        crop_species: cropSpeciesId,
        ...(options?.variety !== undefined ? { variety: options.variety } : {}),
        ...(options?.note ? { note: options.note } : {}),
      },
    ),
  // Moderator-only undo for a moderator removal; no time limit (see
  // reinstate_removed_public_crop on the backend for why a contributor
  // can't just republish their way past a moderation decision).
  restore: (id: number) => http.post<PublicCrop>(`/public-crops/${id}/restore/`, {}),
  hardDelete: (id: number) => http.post<void>(`/public-crops/${id}/hard-delete/`, {}),
  discussionTopics: (id: number) => http.get<PublicCropDiscussionTopic[]>(`/public-crops/${id}/discussion-topics/`),
  createDiscussionTopic: (id: number, data: { title: string; body: string; revision?: number }) =>
    http.post<PublicCropDiscussionTopic>(`/public-crops/${id}/discussion-topics/`, data),
  discussionComments: (id: number, topicId: number) =>
    http.get<PublicCropDiscussionComment[]>(`/public-crops/${id}/discussion-topics/${topicId}/comments/`),
  createDiscussionComment: (id: number, topicId: number, body: string, parent?: number) =>
    http.post<PublicCropDiscussionComment>(`/public-crops/${id}/discussion-topics/${topicId}/comments/`, { body, parent }),
  updateDiscussionComment: (id: number, commentId: number, body: string) =>
    http.patch<PublicCropDiscussionComment>(`/public-crops/${id}/discussion-comments/${commentId}/`, { body }),
  deleteDiscussionComment: (id: number, commentId: number) =>
    http.delete(`/public-crops/${id}/discussion-comments/${commentId}/`),
  versions: (id: number) => http.get<PublicCropRevision[]>(`/public-crops/${id}/versions/`),
  revert: (id: number, data: { version: number; base_version?: number }) =>
    http.post<PublicCrop | PublicCropChangeProposal>(`/public-crops/${id}/revert/`, data),
  getTranslations: (id: number) =>
    http.get<PublicCropTranslations>(`/public-crops/${id}/translations/`),
  updateTranslations: (id: number, translations: Record<string, string>) =>
    http.put<PublicCropTranslations>(`/public-crops/${id}/translations/`, { translations }),
  changeProposals: (id: number) => http.get<PublicCropChangeProposal[]>(`/public-crops/${id}/change-proposals/`),
  // The moderation queue's cross-entry view: pending proposals (default),
  // rejected proposals (#2603) or contributions with a new reply (#2753),
  // which the per-entry endpoint above cannot list.
  pendingChangeProposals: (params?: {
    page?: number;
    page_size?: number;
    status?: PublicCropChangeProposalQueueStatus;
    /** Leaves out prepared changes, which the queue lists in their package (#2931). */
    without_packages?: 1;
  }) =>
    http.get<PublicCropChangeProposalQueuePage>('/public-crops/pending-change-proposals/', { params }),
  /** Every page of a queue view: the moderation page sorts and filters all of it (#3223). */
  allPendingChangeProposals: (params?: {
    status?: PublicCropChangeProposalQueueStatus;
    without_packages?: 1;
  }) => fetchAllPaginated<PublicCropChangeProposal>(
    withQuery('/public-crops/pending-change-proposals/', params),
  ),
  // A contribution's conversation between the moderators and its contributor (#2753).
  moderatorContributionMessages: (id: number) =>
    http.get<ModeratorMessageThread>(`/public-crops/contribution-messages/${id}/`),
  sendModeratorContributionMessage: (id: number, body: string) =>
    http.post<ModeratorMessageThread>(`/public-crops/contribution-messages/${id}/`, { body }),
  markContributionRepliesDone: (id: number) =>
    http.post<ModeratorMessageThread>(`/public-crops/contribution-messages/${id}/mark-done/`, {}),
  // Internal moderator-only notes on a contribution (#3166).
  contributionInternalNotes: (id: number) =>
    http.get<ContributionInternalNotesPayload>(`/public-crops/contribution-notes/${id}/`),
  addContributionInternalNote: (id: number, body: string) =>
    http.post<ContributionInternalNotesPayload>(`/public-crops/contribution-notes/${id}/`, { body }),
  deleteContributionInternalNote: (id: number, noteId: number) =>
    http.delete<ContributionInternalNotesPayload>(`/public-crops/contribution-notes/${id}/${noteId}/`),
  createChangeProposal: (id: number, data: { summary: string; proposed_data: Partial<PublicCrop> }) =>
    http.post<PublicCropChangeProposal>(`/public-crops/${id}/change-proposals/`, data),
  changeProposalReview: (id: number, proposalId: number) =>
    http.get<PublicCropProposalReview>(`/public-crops/${id}/change-proposals/${proposalId}/review/`),
  bulkChangeProposalReview: (proposalIds: number[]) =>
    http.get<PublicCropBulkApprovalPreview>('/public-crops/pending-change-proposals/bulk-review/', {
      params: { ids: proposalIds.join(',') },
    }),
  bulkApproveChangeProposals: (items: PublicCropBulkApprovalItem[], completePackage?: number) =>
    http.post<PublicCropBulkApprovalResult>('/public-crops/pending-change-proposals/bulk-approve/', {
      items,
      ...(completePackage ? { complete_package: completePackage } : {}),
    }),
  // Packages of changes moderators' tokens prepared, with their pending changes (#2931).
  changePackages: () =>
    http.get<{ results: PublicCropChangePackage[] }>('/public-crops/change-packages/'),
  discardChangePackage: (packageId: number) =>
    http.post<{ withdrawn: number }>(`/public-crops/change-packages/${packageId}/discard/`, {}),
  // Totals of the last 90 days of decisions on AI suggestions, without names (#2751).
  moderationSuggestionEvaluation: () =>
    http.get<PublicCropModerationSuggestionEvaluation>(
      '/public-crops/pending-change-proposals/ai-suggestion-evaluation/',
    ),
  approveChangeProposal: (
    id: number,
    proposalId: number,
    reviewNote: string,
    reviewed: PublicCropChangeProposalReviewedState,
    groupDecisions?: PublicCropProposalGroupDecision[],
    groupProvenance?: Record<string, PublicCropFieldProvenanceUpdate | null>,
  ) =>
    http.post<PublicCropChangeProposalApprovalResponse>(
      `/public-crops/${id}/change-proposals/${proposalId}/approve/`,
      {
        review_note: reviewNote,
        ...reviewed,
        ...(groupDecisions ? { group_decisions: groupDecisions } : {}),
        ...(groupProvenance && Object.keys(groupProvenance).length > 0 ? { group_provenance: groupProvenance } : {}),
      },
    ),
  undoApproveChangeProposal: (
    id: number,
    proposalId: number,
    payload: PublicCropChangeProposalUndoApprovalPayload,
  ) =>
    http.post<PublicCropChangeProposal>(
      `/public-crops/${id}/change-proposals/${proposalId}/undo-approve/`,
      payload,
    ),
  rejectChangeProposal: (
    id: number,
    proposalId: number,
    reviewNote = '',
    reviewed?: Pick<
      PublicCropChangeProposalReviewedState,
      | 'expected_version' | 'expected_proposal_updated_at' | 'expected_proposal_revision'
      | 'ai_suggestion_submitted_at'
    >,
  ) =>
    http.post<PublicCropChangeProposalRejectionResponse>(
      `/public-crops/${id}/change-proposals/${proposalId}/reject/`,
      { review_note: reviewNote, ...(reviewed ?? {}) },
    ),
  undoRejectChangeProposal: (
    id: number,
    proposalId: number,
    payload: PublicCropChangeProposalUndoRejectionPayload,
  ) =>
    http.post<PublicCropChangeProposal>(
      `/public-crops/${id}/change-proposals/${proposalId}/undo-reject/`,
      payload,
    ),
  reopenChangeProposal: (
    id: number,
    proposalId: number,
    payload?: Partial<Pick<
      PublicCropChangeProposalReviewedState,
      'expected_proposal_updated_at' | 'expected_proposal_revision'
    >>,
  ) =>
    http.post<PublicCropChangeProposal>(
      `/public-crops/${id}/change-proposals/${proposalId}/reopen/`,
      payload ?? {},
    ),
  mergeChangeProposal: (
    id: number,
    proposalId: number,
    sourceProposalId: number,
    reviewed: Pick<
      PublicCropChangeProposalReviewedState,
      'expected_version' | 'expected_proposal_updated_at' | 'expected_proposal_revision'
    >,
  ) =>
    http.post<PublicCropChangeProposal>(
      `/public-crops/${id}/change-proposals/${proposalId}/merge/`,
      { source_proposal_id: sourceProposalId, ...reviewed },
    ),
  // Moderator-only (#2419): contributions published without review, their
  // conflict-aware revert, the counts, contributor trust and the emergency switch.
  liveContributions: (params?: LiveContributionFilters) =>
    http.get<PaginatedResponse<LiveContribution>>('/public-crops/live-contributions/', { params }),
  markLiveContributionsSeen: (ids: number[]) =>
    http.post<{ updated: number }>('/public-crops/live-contributions/mark-seen/', { ids }),
  liveContributionRevertPreview: (id: number) =>
    http.get<LiveContributionRevertPreview>(`/public-crops/live-contributions/${id}/revert-preview/`),
  revertLiveContribution: (id: number, expectedVersion: number) =>
    http.post<LiveContributionRevertResponse>(
      `/public-crops/live-contributions/${id}/revert/`, { expected_version: expectedVersion },
    ),
  // Moderator-only (#2762): draft, map, preview, commit and revert a crop species change.
  speciesChanges: (params?: { status?: CropSpeciesChangeStatus; page?: number; page_size?: number }) =>
    http.get<PaginatedResponse<CropSpeciesChange>>('/public-crops/species-changes/', { params }),
  speciesChange: (id: number) => http.get<CropSpeciesChange>(`/public-crops/species-changes/${id}/`),
  createSpeciesChange: (data: {
    change_type: CropSpeciesChangeType;
    input_species: number[];
    output_species: number[];
    reason: string;
  }) => http.post<CropSpeciesChange>('/public-crops/species-changes/', data),
  speciesChangePreview: (id: number) =>
    http.get<CropSpeciesChangePreview>(`/public-crops/species-changes/${id}/preview/`),
  setSpeciesChangeEntries: (id: number, entries: CropSpeciesChangeMapping[]) =>
    http.put<CropSpeciesChangePreview>(`/public-crops/species-changes/${id}/entries/`, { entries }),
  commitSpeciesChange: (id: number) =>
    http.post<CropSpeciesChange>(`/public-crops/species-changes/${id}/commit/`),
  revertSpeciesChange: (id: number) =>
    http.post<CropSpeciesChange>(`/public-crops/species-changes/${id}/revert/`),
  cancelSpeciesChange: (id: number) =>
    http.post<CropSpeciesChange>(`/public-crops/species-changes/${id}/cancel/`),
  contributionStats: () => http.get<CropLibraryContributionStats>('/public-crops/contribution-stats/'),
  contributionPolicy: () => http.get<DirectPublicationSwitch>('/public-crops/contribution-policy/'),
  setDirectPublication: (data: { direct_publication_enabled: boolean; reason: string; expected_enabled: boolean }) =>
    http.post<DirectPublicationSwitch>('/public-crops/contribution-policy/', data),
  contributorTrustList: (params?: { level?: ContributorTrustLevel; search?: string; page?: number; page_size?: number }) =>
    http.get<PaginatedResponse<ContributorTrustSummary>>('/public-crops/contributor-trust/', { params }),
  contributorTrust: (userId: number) =>
    http.get<ContributorTrustDetail>(`/public-crops/contributor-trust/${userId}/`),
  setContributorTrust: (
    userId: number,
    data: {
      level: ContributorTrustLevel;
      reason: string;
      expected_level: ContributorTrustLevel;
      expected_decision_id: number | null;
    },
  ) => http.post<ContributorTrustDetail>(`/public-crops/contributor-trust/${userId}/`, data),
  myContributions: (params?: {
    status?: CropLibraryContributionStatusFilter;
    crop_species?: number;
    public_crop?: number;
    search?: string;
    page?: number;
    page_size?: number;
  }) => http.get<CropLibraryContributionsListResponse>('/public-crops/my-contributions/', { params }),
  myContribution: (id: number) =>
    http.get<CropLibraryContributionDetail>(`/public-crops/my-contributions/${id}/`),
  withdrawContribution: (id: number) =>
    http.post<CropLibraryContributionDetail>(`/public-crops/my-contributions/${id}/withdraw/`, {}),
  myContributionMessages: (id: number) =>
    http.get<ContributorMessageThread>(`/public-crops/my-contributions/${id}/messages/`),
  sendContributionReply: (id: number, body: string) =>
    http.post<ContributorMessageThread>(`/public-crops/my-contributions/${id}/messages/`, { body }),
  projectContributions: (params?: {
    status?: CropLibraryContributionStatusFilter;
    crop_species?: number;
    public_crop?: number;
    search?: string;
    page?: number;
    page_size?: number;
  }) => http.get<CropLibraryContributionsListResponse>('/public-crops/project-contributions/', { params }),
  projectContribution: (id: number) =>
    http.get<CropLibraryContributionDetail>(`/public-crops/project-contributions/${id}/`),
};

export const supplierAPI = {
  list: (query?: string) => {
    const params = query ? { q: query } : {};
    return http.get<PaginatedResponse<Supplier>>('/suppliers/', { params });
  },
  listAll: () => fetchAllPaginated<Supplier>('/suppliers/'),
  get: (id: number) => http.get<Supplier>(`/suppliers/${id}/`),
  create: (name: string, homepage_url: string, allowed_domains: string[] = []) => http.post<Supplier>('/suppliers/', { name, homepage_url, allowed_domains }),
  update: (id: number, data: Partial<Supplier>) => http.put<Supplier>(`/suppliers/${id}/`, data),
  deleteUsage: (id: number) => http.get<SupplierDeleteUsage>(`/suppliers/${id}/delete-usage/`),
  unlinkAndDelete: (id: number) => http.post<SupplierUnlinkDeleteResponse>(`/suppliers/${id}/unlink-and-delete/`, {}),
  restoreUnlinkedDelete: (undoPayload: SupplierDeleteUndoPayload) =>
    http.post<SupplierRestoreUnlinkedDeleteResponse>('/suppliers/restore-unlinked-delete/', undoPayload),
  delete: (id: number) => http.delete<SupplierDeleteResponse>(`/suppliers/${id}/`),
};

export const cropSupplierDataAPI = {
  list: () => http.get<PaginatedResponse<CropSupplierData>>('/crop-supplier-data/'),
  create: (data: CropSupplierData) => http.post<CropSupplierData>('/crop-supplier-data/', withActiveProject(data)),
  update: (id: number, data: CropSupplierData) => http.put<CropSupplierData>(`/crop-supplier-data/${id}/`, withActiveProject(data)),
  delete: (id: number) => http.delete(`/crop-supplier-data/${id}/`),
};

export const cropCompanionAPI = {
  // Unpaginated: a project's whole neighbour list, a relation between two
  // Kulturen once (see docs/crop-companions.md).
  list: (expectedProjectId?: number) => http.get<CropCompanion[]>('/crop-companions/', { expectedProjectId }),
  /** One Kultur's relations, from both sides of a pair. */
  listForCrop: (crop: number) => http.get<CropCompanion[]>('/crop-companions/', { params: { crop } }),
  create: (data: Omit<CropCompanion, 'id'>) => http.post<CropCompanion>('/crop-companions/', data),
  update: (id: number, data: Partial<CropCompanion>) => http.patch<CropCompanion>(`/crop-companions/${id}/`, data),
  delete: (id: number) => http.delete(`/crop-companions/${id}/`),
  /** Saves a Kultur's whole list (the crop form); returns the Kultur's relations afterwards. */
  replace: (crop: number, relations: CompanionReplaceItem[]) => http.put<CropCompanion[]>(
    '/crop-companions/replace/', { crop, relations },
  ),
};

export const bedAPI = {
  list: () => http.get<PaginatedResponse<Bed>>('/beds/'),
  listAll: (sourceSeason?: number | null, signal?: AbortSignal) =>
    fetchAllPaginated<Bed>('/beds/', signal, sourceSeason),
  get: (id: number) => http.get<Bed>(`/beds/${id}/`),
  create: (data: Bed) => http.post<Bed>('/beds/', withActiveProject(data)),
  /** Creates a whole series of beds in one field atomically (all or none). */
  bulkCreate: (data: BulkBedCreatePayload) => http.post<Bed[]>('/beds/bulk-create/', data),
  undoBulkCreate: (token: string) => http.post('/beds/undo-bulk-create/', { token }),
  update: (id: number, data: Bed, options?: { graphicPositionEdit: boolean }) =>
    http.put<Bed>(`/beds/${id}/`, withActiveProject({
      ...data, ...(options?.graphicPositionEdit && { graphic_position_edit: true }),
    })),
  delete: (id: number) => http.delete(`/beds/${id}/`),
};

/** A parcel save also names the beds that changed with its length (#3358). */
type SavedField = Field & { bed_lengths?: BedLengthChange & { batch_id: number } };

const growingAreaURL = (kind: GrowingAreaKind, id: number) =>
  `/${{ bed: 'beds', field: 'fields', location: 'locations' }[kind]}/${id}/`;
const correctionParams = { geometry_action: 'correction' };

export const growingAreaGeometryAPI = {
  updateFromGraphic: (kind: GrowingAreaKind, id: number, data: GraphicMeasurementUpdate,
    options: { correction?: boolean; automatic?: boolean } = {}) =>
    http.patch<Bed | SavedField | Location>(growingAreaURL(kind, id), {
      ...data, ...(kind !== 'location' && { graphic_position_edit: true }),
    }, { params: options.correction ? correctionParams : options.automatic ? { graphic_measurement: 'checked' } : undefined }),
  correctMeasurements: (kind: GrowingAreaKind, id: number, data: {
    length_m?: number | null; width_m?: number | null; area_sqm?: number;
    expected_geometry: GraphicMeasurementUpdate['expected_geometry'];
  }) => http.patch<Bed | Field | Location>(growingAreaURL(kind, id), data, { params: correctionParams }),
  preview: (data: GeometryChangeRequest) =>
    http.post<GeometryChangePreview>('/growing-area-geometry/preview/', data),
  confirm: (token: string, requestId: string) =>
    http.post<Record<string, unknown>>('/growing-area-geometry/confirm/', {
      token, request_id: requestId,
    }),
  /** Gives the beds that followed a longer parcel their earlier length back (#3358). */
  resetBeds: (batchId: number, requestId: string) =>
    http.post<{ batch_id: number; bed_lengths: BedLengthChange }>('/growing-area-geometry/reset-beds/', {
      batch_id: batchId, request_id: requestId,
    }),
};

/** Checked removal of one or several growing areas of one kind (#1637). */
export const growingAreaRemovalAPI = {
  preview: (data: {
    kind: GrowingAreaKind;
    ids: number[];
    season?: number | null;
    resolution?: 'keep' | 'delete';
    dependency_page?: import('./types').AreaRemovalDependencyPage;
    graphic_layout?: import('./types').AreaRemovalGraphicLayout;
  }, signal?: AbortSignal) =>
    http.post<AreaRemovalPreview>('/growing-area-removal/preview/', data, { signal }),
  /** A Graphic removal sends the checked layout again; its token only names it (#2128). */
  confirm: (confirmation: import('./types').AreaRemovalConfirmation) =>
    http.post<AreaRemovalReceipt>('/growing-area-removal/confirm/', confirmation),
  confirmGroup: (removals: readonly import('./types').AreaRemovalConfirmation[]) =>
    http.post<{ batch_id: number; removals: AreaRemovalReceipt[] }>(
      '/growing-area-removal/confirm-group/', { removals },
    ),
};

export const harvestAPI = {
  list: (planId?: number, signal?: AbortSignal, recordSeasonId?: number) => fetchAllPaginated<HarvestRecord>(
    planId === undefined ? '/harvests/'
      : `/harvests/?planting_plan=${planId}${recordSeasonId === undefined ? '' : `&record_season=${recordSeasonId}`}`,
    signal,
  ),
  summary: (signal?: AbortSignal) => http.get<HarvestTotals>('/harvests/summary/', { signal }),
  suggestions: (crop: number, date: string, signal?: AbortSignal) => (
    http.get<HarvestPlanSuggestion[]>('/harvests/suggestions/', { params: { crop, date }, signal })
  ),
  create: (data: HarvestWrite) => http.post<HarvestRecord>('/harvests/', data),
  patch: (id: number, data: Partial<HarvestWrite>) => http.patch<HarvestRecord>(`/harvests/${id}/`, data),
  delete: (id: number) => http.delete(`/harvests/${id}/`),
};

export const cropLossAPI = {
  listForPlan: (planId: number, signal?: AbortSignal, recordSeasonId?: number) => fetchAllPaginated<CropLoss>(
    `/crop-losses/?planting_plan=${planId}${recordSeasonId === undefined ? '' : `&record_season=${recordSeasonId}`}`,
    signal,
  ),
  create: (data: CropLossWrite) => http.post<CropLoss>('/crop-losses/', data),
  patch: (id: number, data: Omit<CropLossWrite, 'planting_plan'>) => http.patch<CropLoss>(`/crop-losses/${id}/`, data),
  delete: (id: number) => http.delete(`/crop-losses/${id}/`),
};

type CalendarHarvestWindow = SeasonalHarvestPeriod & { occurrence_start_date: string };
interface CalendarHarvestPage {
  windows_by_plan: Record<string, CalendarHarvestWindow[]>;
  next_start_date: string | null;
}

/**
 * Lets a plant move retire a plan whose plants all joined a matching plan (#2126). The server
 * treats a request without it as coming from a tab opened before that and keeps the plan.
 */
const CONSOLIDATING_MOVE = { consolidate: true } as const;

export const plantingPlanAPI = {
  previousRowSettings: (cropId: number, projectId: number, signal: AbortSignal) =>
    fetchAllPaginated<import('./types').PreviousRowSettings>(
      `/planting-plans/row-settings/?crop=${cropId}`, signal, undefined, projectId,
    ),
  list: () => http.get<PaginatedResponse<PlantingPlan>>('/planting-plans/'),
  listAll: (signal?: AbortSignal, sourceSeason?: number | null) =>
    fetchAllPaginated<PlantingPlan>('/planting-plans/', signal, sourceSeason),
  listForArea: (type: 'bed' | 'field' | 'location', id: number, signal?: AbortSignal) =>
    fetchAllPaginated<PlantingPlan>(`/planting-plans/?${type}=${id}`, signal),
  listIndividualAtLocation: (id: number, signal?: AbortSignal) =>
    fetchAllPaginated<PlantingPlan>(`/planting-plans/?individual_location=${id}`, signal),
  listGrowingAreaPlans: (signal?: AbortSignal) =>
    fetchAllPaginated<import('./types').GrowingAreaPlanSummary>('/planting-plans/?growing_area_hierarchy=true', signal),
  get: (id: number) => http.get<PlantingPlan>(`/planting-plans/${id}/`),
  getAcrossSeasons: (id: number, signal?: AbortSignal, harvestYear?: number, recordSeasonId?: number) =>
    http.get<import('./types').PlantingPlanDetail>(`/planting-plans/${id}/`, {
      params: {
        across_seasons: true, harvest_year: harvestYear,
        ...(recordSeasonId === undefined ? {} : { record_season: recordSeasonId }),
      }, signal,
    }),
  create: (data: PlantingPlan & { request_id?: string }) => http.post<PlantingPlan>('/planting-plans/', withActiveProject(data)),
  createIndividual: (data: Pick<PlantingPlan, 'crop' | 'parcel' | 'planting_date' | 'cultivation_type' | 'placement_mode'>
    & Partial<Pick<PlantingPlan, 'bed' | 'site' | 'quantity' | 'notes' | 'planned_propagation_start_date' | 'planned_sowing_date'
      | 'growing_method' | 'actual_sowing_date' | 'actual_transplanting_date' | 'season' | 'planning_type'>>
    & { confirm_season?: boolean }
    & import('./types').IndividualPlacementInput) =>
    http.post<PlantingPlan>('/planting-plans/', data),
  saveIndividualPlacement: (id: number, placement_updated_at: string, data: import('./types').IndividualPlacementInput) =>
    http.patch<PlantingPlan>(`/planting-plans/${id}/individual-placement/`, { ...data, placement_updated_at }),
  /** Removes saved plants, or only their positions, across plans as one validated batch (#1727). */
  removeIndividualStems: (data: {
    request_id: string;
    mode: 'plant' | 'position';
    plans: { plan: number; placement_updated_at: string; stems: string[] }[];
  }) => http.post<{ batch_id: number; plans: PlantingPlan[] }>('/planting-plans/individual-removal/', data),
  translateIndividualStems: (id: number, data: {
    placement_updated_at: string; stems: string[]; dx_m: number; dy_m: number; coordinate_places?: number;
    scene?: import('./types').GraphicPlacementScene;
  }) => http.post<{ plan: PlantingPlan; batch_id: number | null }>(`/planting-plans/${id}/graphic-translation/`, data),
  moveIndividualStem: (id: number, data: {
    placement_updated_at: string;
    coordinate_places?: number;
    scene: import('./types').GraphicPlacementScene;
    points: (import('./types').GraphicStemPoint & { id: string })[];
  }) => http.post<import('./types').IndividualMoveResponse>(`/planting-plans/${id}/graphic-move/`,
    data.points.length === 1 ? { placement_updated_at: data.placement_updated_at, scene: data.scene,
      point: data.points[0], stem: data.points[0].id, ...CONSOLIDATING_MOVE,
      ...(data.coordinate_places !== undefined && { coordinate_places: data.coordinate_places }) } : { ...data, ...CONSOLIDATING_MOVE }),
  previewGraphicPlacement: (data: import('./types').GraphicPlacementInput, signal?: AbortSignal) =>
    http.post<{ groups: import('./types').GraphicAppendGroup[] }>('/planting-plans/graphic-placement-preview/', data, { signal }),
  saveGraphicPlacement: (data: import('./types').GraphicPlacementInput) =>
    http.post<import('./types').IndividualMoveResponse>('/planting-plans/graphic-placement/', { ...data, ...CONSOLIDATING_MOVE }),
  moveCropLayouts: (data: import('./types').CropLayoutMoveInput) => http.post<{
    batch_id: number; members: { id: number; bed: number | null; layout: import('./types').PlantLayout; updated_at: string }[];
  }>('/planting-plans/layout-move/', data),
  previewCropLayoutConversion: (id: number, expected_updated_at: string, graphic_scene?: import('./types').GraphicPlacementScene) =>
    http.post<{ plants: number; area_sqm: number | string; confirmation_token: string }>(
      `/planting-plans/${id}/layout-conversion/`, { expected_updated_at, graphic_scene },
    ),
  convertCropLayout: (id: number, expected_updated_at: string, confirmation_token: string,
    graphic_scene?: import('./types').GraphicPlacementScene) =>
    http.post<{ plan: PlantingPlan; undo_batch_id: number }>(
      `/planting-plans/${id}/layout-conversion/`, { expected_updated_at, confirmation_token, graphic_scene },
    ),
  applyGraphicGroup: (operations: readonly import('./types').GraphicPlantingOperation[]) =>
    http.post<{ batch_id: number | null; plans: PlantingPlan[]; retired_plans: number[];
      reassignment: import('./types').IndividualMoveReassignment }>('/planting-plans/graphic-group/', { operations }),
  previewCropLayoutPlacement: (id: number, layout: import('./types').PlantLayout | null, expected_updated_at: string,
    spacing?: import('./types').CropLayoutSpacingInput, graphic_scene?: import('./types').GraphicPlacementScene) =>
    http.post<import('./types').CropLayoutPlacementPreview>(`/planting-plans/${id}/layout-placement/`, {
      layout, expected_updated_at, graphic_scene, ...spacing,
    }),
  saveCropLayoutPlacement: (id: number, layout: import('./types').PlantLayout | null, expected_updated_at: string,
    confirmed_allocation: import('./types').CropLayoutAllocation, spacing?: import('./types').CropLayoutSpacingInput,
    confirmation_token?: string, graphic_scene?: import('./types').GraphicPlacementScene) =>
    http.post<PlantingPlan & { undo_batch_id: number | null }>(`/planting-plans/${id}/layout-placement/`, {
      layout, expected_updated_at, confirmed_allocation, confirmation_token, graphic_scene, ...spacing,
    }),
  /** Writes nothing: asks whether saving `data` would lose the plan's crop layout (#3505). */
  checkBedChange: (id: number, data: Partial<PlantingPlan>) =>
    http.post<{ code: import('./types').PlacementMoveRefusal | null }>(
      `/planting-plans/${id}/bed-change-check/`, data,
    ),
  /** `checkBedArea` makes the server reject a prospective change beyond the bed's free area (#1519). */
  update: (id: number, data: PlantingPlan, options: { checkBedArea?: boolean } = {}) => (options.checkBedArea
    ? http.put<PlantingPlan>(`/planting-plans/${id}/`, withActiveProject(data), { params: { check_bed_area: true } })
    : http.put<PlantingPlan>(`/planting-plans/${id}/`, withActiveProject(data))),
  patch: (
    id: number,
    data: Partial<PlantingPlan>,
    sourceSeason?: number,
    options: { checkBedArea?: boolean } = {},
  ) => {
    const config = seasonRequestConfig(sourceSeason);
    return http.patch<PlantingPlan>(
      `/planting-plans/${id}/`,
      withActiveProject(data),
      options.checkBedArea ? { ...config, params: { check_bed_area: true } } : config,
    );
  },
  saveHarvestActualDates: (id: number, recordSeasonId: number, data: HarvestActualDateUpdate, sourceSeason?: number) =>
    http.patch<HarvestActualDateResult>(`/planting-plans/${id}/harvest-actual-dates/`, data, {
      params: { record_season: recordSeasonId },
      ...seasonRequestConfig(sourceSeason),
    }),
  calendarHarvestWindows: async (startDate: string, endDate: string, signal: AbortSignal) => {
    const windowsByPlan: Record<string, CalendarHarvestWindow[]> = {};
    let nextStart: string | null = startDate;
    while (nextStart) {
      const { data }: { data: CalendarHarvestPage } = await http.get<CalendarHarvestPage>(
        '/planting-plans/calendar-harvest-windows/',
        { params: { start_date: nextStart, end_date: endDate }, signal },
      );
      for (const [planId, windows] of Object.entries(data.windows_by_plan)) {
        const collected = windowsByPlan[planId] ??= [];
        for (const window of windows) {
          const previous = collected.at(-1);
          if (previous?.occurrence_start_date === window.occurrence_start_date) {
            // One occurrence can straddle the page boundary at the end of the year.
            previous.end_date = window.end_date;
          } else {
            collected.push(window);
          }
        }
      }
      nextStart = data.next_start_date;
    }
    return windowsByPlan;
  },
  setHarvestWindow: (id: number, year: number, period: SeasonalHarvestPeriod, sourceSeason?: number) =>
    http.put<HarvestWindowUpdate>(`/planting-plans/${id}/harvest-window/${String(year).padStart(4, '0')}/`,
      period, seasonRequestConfig(sourceSeason)),
  resetHarvestWindow: (id: number, year: number, sourceSeason?: number) =>
    http.delete<HarvestWindowUpdate>(`/planting-plans/${id}/harvest-window/${String(year).padStart(4, '0')}/`,
      seasonRequestConfig(sourceSeason)),
  delete: (id: number, sourceSeason?: number) =>
    http.delete(`/planting-plans/${id}/`, seasonRequestConfig(sourceSeason)),
  remainingArea: (params: {
    bed_id: number;
    start_date: string;
    end_date?: string;
    clearing_date?: string;
    harvest_start_date?: string;
    crop_id?: number;
    cultivation_type?: PlantingPlan['cultivation_type'];
    exclude_plan_id?: number;
    area_sqm?: number;
    /** The plan's growing method, blank for none; omitted, an edited plan keeps its own (#2912). */
    growing_method_id?: number | '';
  }, sourceSeason?: number) =>
    http.get<RemainingAreaResponse>('/planting-plans/remaining-area/', { params, ...seasonRequestConfig(sourceSeason) }),
  rotationCheck: (params: RotationQueryParams & { bed_id: number }) =>
    http.get<RotationCheckResponse>('/planting-plans/rotation-check/', { params }),
  siteSuitabilityCheck: (params: { crop_id: number; bed_id: number }) =>
    http.get<Pick<PlantingPlan, 'site_suitability_findings'>>('/planting-plans/site-suitability-check/', { params }),
  bedSuggestions: (params: RotationQueryParams) =>
    http.get<BedSuggestionsResponse>('/planting-plans/bed-suggestions/', { params }),
  timingWindowCheck: (params: {
    crop_id: number;
    planting_date: string;
    cultivation_type?: string;
    planned_propagation_start_date?: string;
    planned_sowing_date?: string;
    /** The planned bed or parcel: its parcel's growing environment selects the windows. */
    bed_id?: number;
    parcel_id?: number;
    /** The plan's growing method: its windows and propagation replace the crop's (#2912). */
    growing_method_id?: number;
  }) =>
    http.get<{ timing_window_findings: TimingWindowFinding[] } & Pick<PlantingPlan, 'germination_findings' | 'expected_emergence'>>('/planting-plans/timing-window-check/', { params }),
};



export const seasonAPI = {
  list: () => http.get<PaginatedResponse<Season>>('/seasons/', { params: { page_size: 1000 } }),
  create: (data: { start_date: string; end_date: string; custom_label?: string }) =>
    http.post<Season>('/seasons/', data),
  createAndCopy: (data: { start_date: string; end_date: string; source_season_id: number; use_actual_dates?: boolean }
    & Partial<ParcelRotationConfirmation>) =>
    http.post<Season>('/seasons/create-and-copy/', data),
  update: (id: number, data: Partial<{ custom_label: string; start_date: string; end_date: string }>) =>
    http.patch<Season>(`/seasons/${id}/`, data),
  delete: (id: number) => http.delete(`/seasons/${id}/`),
  undelete: (id: number) => http.post<Season>(`/seasons/${id}/undelete/`, {}),
  copyFrom: (targetId: number, sourceSeasonId: number, rotationConflicts?: SeasonCopyRotationMode,
    useActualDates = false, parcelRotation?: ParcelRotationConfirmation) =>
    http.post<SeasonCopyFromResponse>(`/seasons/${targetId}/copy-from/`, {
      source_season_id: sourceSeasonId,
      ...(rotationConflicts ? { rotation_conflicts: rotationConflicts } : {}),
      ...(useActualDates ? { use_actual_dates: true } : {}),
      ...parcelRotation,
    }),
  copyPreview: (targetId: number, sourceSeasonId: number, useActualDates = false, rotateParcels?: boolean,
    rotationConflicts?: SeasonCopyRotationMode) =>
    http.get<SeasonCopyPreview>(`/seasons/${targetId}/copy-preview/`, {
      params: {
        source_season_id: sourceSeasonId,
        ...(useActualDates ? { use_actual_dates: 'true' } : {}),
        rotate_parcels: rotateParcels,
        // The treatment decides which rotated copies need area on their bed (#1573).
        ...(rotationConflicts ? { rotation_conflicts: rotationConflicts } : {}),
      },
    }),
  dueSuggestion: () => http.get<SeasonDueSuggestion>('/seasons/due-suggestion/'),
  createFirst: (data: { start_year: number; start_month: number }) =>
    http.post<Season>('/seasons/create-first/', data),
  creationOptions: (params?: {
    manual_start_date?: string;
    use_actual_dates?: boolean;
    source_season_id?: number;
    copy_target?: SeasonCreationCopyTarget;
    rotate_parcels?: boolean;
  }, signal?: AbortSignal) =>
    http.get<SeasonCreationOptions>('/seasons/creation-options/', { params, signal }),
  createTransition: (data: { copy: boolean; source_season_id?: number; use_actual_dates?: boolean }
    & Partial<SeasonTransitionPeriods & ParcelRotationConfirmation>) =>
    http.post<SeasonCreateTransitionResponse>('/seasons/create-transition/', data),
};

export const parcelRotationAPI = {
  list: () => http.get<ParcelRotationGroup[]>('/parcel-rotation-groups/'),
  create: (data: ParcelRotationConfiguration) =>
    http.post<ParcelRotationGroup>('/parcel-rotation-groups/', data),
  update: (id: number, data: ParcelRotationConfiguration) =>
    http.put<ParcelRotationGroup>(`/parcel-rotation-groups/${id}/`, data),
  remove: (id: number) => http.delete(`/parcel-rotation-groups/${id}/`),
};

export const seasonPatternAPI = {
  get: () => http.get<SeasonPattern>('/season-pattern/'),
  update: (data: { start_day: number; start_month: number }) =>
    http.patch<SeasonPattern>('/season-pattern/', data),
  preview: (params?: { start_day?: number; start_month?: number }) =>
    http.get<SeasonPatternPreviewResponse>('/season-pattern/preview/', { params }),
};

export const seasonSetupAPI = {
  status: (params?: { start_day?: number; start_month?: number }) =>
    http.get<SeasonSetupStatus>('/season-setup/status/', { params }),
  apply: (data: { start_day: number; start_month: number }) =>
    http.post<SeasonSetupApplyResponse>('/season-setup/apply/', data),
};

export const layoutAPI = {
  listByLocation: (locationId: number, signal?: AbortSignal, expectedProjectId?: number) => {
    const path = `/locations/${locationId}/layouts/`;
    return signal || expectedProjectId !== undefined
      ? http.get<LocationLayoutsResponse>(path, { signal, expectedProjectId })
      : http.get<LocationLayoutsResponse>(path);
  },
  saveByLocation: (locationId: number, payload: LocationLayoutsPayload) =>
    http.put<LocationLayoutsResponse>(`/locations/${locationId}/layouts/`, payload),
  moveByLocation: (locationId: number, payload: GraphicAreaMovePayload) =>
    http.patch<LocationLayoutsResponse & { batch_id: number }>(`/locations/${locationId}/layouts/`, payload),
};


export const mediaFileAPI = {
  upload: (file: File) => {
    const formData = new FormData();
    formData.append('file', file, file.name || 'crop-media');
    return http.post<MediaFileRef>('/media-files/upload/', formData);
  },
};

export const noteAttachmentAPI = {
  list: (noteId: number) => http.get<NoteAttachment[]>(`/notes/${noteId}/attachments/`),
  upload: (noteId: number, file: File, caption = '', onUploadProgress?: (progress: number) => void) => {
    const formData = new FormData();
    formData.append('image', file, file.name || 'note-attachment');
    formData.append('caption', caption);
    return http.post<NoteAttachment>(`/notes/${noteId}/attachments/`, formData, {
      onUploadProgress: (event) => {
        if (!onUploadProgress || !event.total) return;
        onUploadProgress(Math.round((event.loaded / event.total) * 100));
      },
    });
  },
  delete: (attachmentId: number) => http.delete(`/attachments/${attachmentId}/`),
  restore: (attachmentId: number) =>
    http.post<NoteAttachment>(`/attachments/${attachmentId}/restore/`),
};

export const seedDemandAPI = {
  list: (supplierSelection?: string) => http.get<PaginatedResponse<SeedDemand>>('/seed-demand/', {
    params: supplierSelection ? { supplier_selection: supplierSelection } : {},
  }),
  saveSupplierSelection: (cropId: number, supplierId: number | null) =>
    http.post<{ crop_id: number; selected_supplier_id: number | null }>('/seed-demand/', {
      crop_id: cropId,
      supplier_id: supplierId,
    }),
};

export const youngPlantDemandAPI = {
  list: (reservePercent: number) => http.get<PaginatedResponse<YoungPlantDemand>>('/young-plant-demand/', {
    params: { reserve_percent: reservePercent },
  }),
};

export const yieldCalendarAPI = {
  // No year: the endpoint scopes to the active season (via the X-Season-Id
  // header) and returns every ISO year that season spans. An explicit year is
  // still accepted for direct API callers.
  list: (year?: number) =>
    http.get<YieldCalendarWeek[]>('/yield-calendar/', {
      params: year === undefined ? {} : { year },
    }),
  forecast: (query?: YieldForecastQuery, signal?: AbortSignal) => {
    const params = new URLSearchParams({ include_incomplete: 'true' });
    const scope = {
      location_id: query?.locationId, field_id: query?.fieldId, bed_id: query?.bedId,
      start_date: query?.startDate, end_date: query?.endDate,
    };
    for (const [name, value] of Object.entries(scope)) {
      if (value !== null && value !== undefined && value !== '') params.set(name, String(value));
    }
    return http.get<YieldCalendarForecast>('/yield-calendar/', { params, signal });
  },
  comparisonFilterOptions: (signal: AbortSignal) => http.get<YieldComparisonFilterOptions>(
    '/yield-calendar/comparison/', { params: { filters: true }, signal },
  ),
  comparison: (filters: Omit<YieldComparisonFilters, 'cropKeys'>, cropIds: number[], signal: AbortSignal) => {
    const params = new URLSearchParams({ season_window: filters.seasonWindow });
    cropIds.forEach(id => params.append('crop_id', String(id)));
    const ids = {
      location_id: filters.locationId, field_id: filters.fieldId,
      bed_id: filters.bedId, variety_id: filters.varietyId,
    };
    for (const [name, id] of Object.entries(ids)) {
      if (id !== null) params.set(name, String(id));
    }
    return http.get<YieldComparison>('/yield-calendar/comparison/', { params, signal });
  },
};

export const fieldAPI = {
  list: () => http.get<PaginatedResponse<Field>>('/fields/'),
  listAll: (sourceSeason?: number | null, signal?: AbortSignal) =>
    fetchAllPaginated<Field>('/fields/', signal, sourceSeason),
  get: (id: number) => http.get<Field>(`/fields/${id}/`),
  create: (data: Field) => http.post<Field>('/fields/', withActiveProject(data)),
  update: (id: number, data: Field, options?: { graphicPositionEdit: boolean }) =>
    http.put<SavedField>(`/fields/${id}/`, withActiveProject({
      ...data, ...(options?.graphicPositionEdit && { graphic_position_edit: true }),
    })),
  duplicate: (id: number, data: FieldDuplicatePayload) =>
    http.post<FieldDuplicateResponse>(`/fields/${id}/duplicate/`, data),
  delete: (id: number) => http.delete(`/fields/${id}/`),
};

export const locationAPI = {
  list: () => http.get<PaginatedResponse<Location>>('/locations/'),
  listAll: (sourceSeason?: number | null, signal?: AbortSignal) =>
    fetchAllPaginated<Location>('/locations/', signal, sourceSeason),
  get: (id: number) => http.get<Location>(`/locations/${id}/`),
  create: (data: Location) => http.post<Location>('/locations/', withActiveProject(data)),
  update: (id: number, data: Location) => http.put<Location>(`/locations/${id}/`, withActiveProject(data)),
  updatePathSpacing: (id: number, data: LocationPathSpacing) =>
    http.patch<Location>(`/locations/${id}/`, data),
  delete: (id: number) => http.delete(`/locations/${id}/`),
};

export interface GrowingAreaImportRequestPayload {
  areas: GrowingAreaImportAreaInput[];
  expected_project_id?: number;
  expected_season_id?: number | null;
  source_project_id?: number | null;
  request_id?: string;
  replace_default_location_id?: number | null;
}

export const growingAreaImportAPI = {
  preview: (
    payload: GrowingAreaImportRequestPayload,
    options?: { expectedProjectId?: number; seasonId?: number | null; signal?: AbortSignal },
  ) => http.post<GrowingAreaImportPreviewResponse>(
    '/growing-area-imports/preview/',
    payload,
    {
      signal: options?.signal,
      expectedProjectId: options?.expectedProjectId,
      ...seasonRequestConfig(options?.seasonId),
    },
  ),
  apply: (
    payload: GrowingAreaImportRequestPayload,
    options?: { expectedProjectId?: number; seasonId?: number | null },
  ) => http.post<GrowingAreaImportApplyResponse>(
    '/growing-area-imports/apply/',
    payload,
    {
      expectedProjectId: options?.expectedProjectId,
      ...seasonRequestConfig(options?.seasonId),
    },
  ),
};

export interface PlantingPlanImportRequestPayload {
  plans: PlantingPlanImportRowInput[];
  expected_project_id?: number;
  expected_season_id?: number | null;
  source_project_id?: number | null;
  resolutions?: PlantingPlanImportResolutions;
  confirm_create_seasons?: string[];
  request_id?: string;
}

export const plantingPlanImportAPI = {
  preview: (
    payload: PlantingPlanImportRequestPayload,
    options?: { expectedProjectId?: number; seasonId?: number | null; signal?: AbortSignal },
  ) => http.post<PlantingPlanImportPreviewResponse>(
    '/planting-plan-imports/preview/',
    payload,
    {
      signal: options?.signal,
      expectedProjectId: options?.expectedProjectId,
      ...seasonRequestConfig(options?.seasonId),
    },
  ),
  apply: (
    payload: PlantingPlanImportRequestPayload,
    options?: { expectedProjectId?: number; seasonId?: number | null },
  ) => http.post<PlantingPlanImportApplyResponse>(
    '/planting-plan-imports/apply/',
    payload,
    {
      expectedProjectId: options?.expectedProjectId,
      ...seasonRequestConfig(options?.seasonId),
    },
  ),
};

export interface ProjectPayload {
  id: number;
  name: string;
  slug: string;
  description: string;
  region: ProjectRegion;
  default_currency: string;
  unit_system: UnitSystem;
  default_bed_length_m: number | null;
  default_bed_width_m: number | null;
  is_active: boolean;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  allow_succession_during_harvest: boolean;
  succession_min_days_after_harvest_start: number;
  /** On: a crop library swap waits for the crop species review instead of applying itself (#2762). */
  confirm_crop_library_changes: boolean;
}

export type ProjectSchedulingSettings = Pick<
  ProjectPayload,
  'allow_succession_during_harvest' | 'succession_min_days_after_harvest_start' | 'confirm_crop_library_changes'
>;

export type ProjectRegion = 'germany' | 'austria' | 'switzerland';

export interface ProjectInvitationPayload {
  id: number;
  email: string;
  role: 'admin' | 'member';
  token: string;
  status: 'pending' | 'accepted' | 'revoked';
  resolved_status: 'pending' | 'accepted' | 'revoked' | 'expired';
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface ProjectMemberPayload {
  id: number;
  user: number;
  user_email: string;
  user_display_name: string;
  project: number;
  role: 'admin' | 'member';
  created_at: string;
}

export interface InvitationPublicStatus {
  code: string;
  token?: string;
  project_name?: string;
  email_masked?: string;
  requires_auth: boolean;
  expires_at?: string;
}

export interface InvitationAcceptResponse {
  code: string;
  detail: string;
  project_id?: number;
  project?: {
    id: number;
    name: string;
    slug: string;
  };
}

export interface VersionResponse {
  version: string;
}

export const projectAPI = {
  create: (data: { name: string; description?: string; unit_system?: UnitSystem }) =>
    http.post<ProjectPayload>('/projects/', data),
  createDemo: () =>
    http.post<ProjectPayload>('/projects/create-demo/', {}),
  get: (projectId: number) =>
    http.get<ProjectPayload>(`/projects/${projectId}/`),
  update: (projectId: number, data: Partial<Pick<
    ProjectPayload, 'name' | 'region' | 'default_currency' | 'unit_system' | 'default_bed_length_m' | 'default_bed_width_m'
  >> & Partial<ProjectSchedulingSettings>) =>
    http.patch<ProjectPayload>(`/projects/${projectId}/`, data),
  delete: (projectId: number) =>
    http.delete(`/projects/${projectId}/`),
  listDeleted: () =>
    http.get<PaginatedResponse<ProjectPayload> | ProjectPayload[]>('/projects/', { params: { deleted: true } }),
  restore: (projectId: number) =>
    http.post<ProjectPayload>(`/projects/${projectId}/restore/`),
  permanentDelete: (projectId: number) =>
    http.delete(`/projects/${projectId}/permanent/`),
  invite: (projectId: number, data: { email: string; role: 'admin' | 'member' }) =>
    // The invitee without an explicit account language gets the email in the
    // inviter's current UI language (docs/i18n.md, "E-Mails").
    http.post(`/projects/${projectId}/invitations/`, data, { params: { language: getCurrentUiLanguage() } }),
  listMembers: (projectId: number, signal?: AbortSignal) =>
    http.get<ProjectMemberPayload[]>(`/projects/${projectId}/members/`, signal ? { signal } : undefined),
  updateMember: (projectId: number, membershipId: number, role: 'admin' | 'member') =>
    http.patch<ProjectMemberPayload>(`/projects/${projectId}/members/`, { membership_id: membershipId, role }),
  removeMember: (projectId: number, membershipId: number) =>
    http.delete(`/projects/${projectId}/members/`, { data: { membership_id: membershipId } }),
  listInvitations: (projectId: number) =>
    http.get<ProjectInvitationPayload[]>(`/projects/${projectId}/invitations/`),
  revokeInvitation: (projectId: number, invitationId: number) =>
    http.post(`/projects/${projectId}/invitations/${invitationId}/revoke/`),
  getInvitationStatus: (token: string) =>
    http.get<InvitationPublicStatus>(`/project-invitations/${token}/`),
  getPendingInvitation: () =>
    http.get<InvitationPublicStatus>('/project-invitations/pending/'),
  clearPendingInvitation: () =>
    http.delete('/project-invitations/pending/'),
  acceptPendingInvitation: () =>
    http.post<InvitationAcceptResponse>('/project-invitations/pending/accept/'),
  acceptInvitationByToken: (token: string) =>
    http.post<InvitationAcceptResponse>(`/project-invitations/${token}/accept/`),
  acceptInvitation: (token: string) =>
    http.post<InvitationAcceptResponse>('/invitations/accept/', { token }),
};

export const versionAPI = {
  get: () => http.get<VersionResponse>('/version/'),
};

export type FeedbackCategory = 'bug' | 'idea' | 'question' | 'other';

export interface FeedbackPayload {
  /** Empty string when the user picked no category — the field is optional. */
  category: FeedbackCategory | '';
  message: string;
  project_name: string;
  route: string;
  browser_info: string;
  /** When true the backend attaches the account email as the mail's reply-to. */
  contact_consent: boolean;
}

export interface FeedbackResponse {
  id: number;
  email_delivered: boolean;
}

export const feedbackAPI = {
  submit: (payload: FeedbackPayload) => http.post<FeedbackResponse>('/feedback/', payload),
};

/**
 * Project-bound API tokens for external agents.
 *
 * `create` is the only call that ever returns the plaintext token; the backend
 * stores it hashed and cannot show it again. Revocation is a DELETE that marks
 * the token revoked rather than removing the audit row.
 */
export const apiTokenAPI = {
  list: () => http.get<ApiToken[]>('/api-tokens/'),
  create: (payload: ApiTokenCreatePayload) =>
    http.post<ApiTokenCreated>('/api-tokens/', payload),
  revoke: (id: number) => http.delete<ApiToken>(`/api-tokens/${id}/`),
};

/**
 * Session-only self-service management and OAuth 2.1 consent calls for remote
 * MCP connections — see docs/mcp.md.
 */
export const mcpOAuthAPI = {
  listConnections: () => http.get<McpOAuthConnection[]>('/mcp/oauth/connections/'),
  updateConnection: (id: number, payload: McpOAuthConnectionUpdatePayload) =>
    http.patch<McpOAuthConnection>(`/mcp/oauth/connections/${id}/`, payload),
  revokeConnection: (id: number) =>
    http.delete<McpOAuthConnection>(`/mcp/oauth/connections/${id}/`),
  getAuthorizeContext: (params: URLSearchParams) =>
    http.get<McpOAuthAuthorizeContext>(`/mcp/oauth/authorize/context/?${params.toString()}`),
  submitAuthorizeDecision: (payload: McpOAuthAuthorizeDecisionPayload) =>
    http.post<McpOAuthAuthorizeDecisionResponse>('/mcp/oauth/authorize/decision/', payload),
};

/**
 * Platform-scoped crop-species API token, superuser-only — see
 * docs/crop-library-api-tokens.md. A separate credential and endpoint from
 * `apiTokenAPI` above: not project-bound, and only reaches `/crop-species/`.
 */
export const cropLibraryTokenAPI = {
  list: () => http.get<CropLibraryToken[]>('/crop-library-tokens/'),
  create: (payload: CropLibraryTokenCreatePayload) =>
    http.post<CropLibraryTokenCreated>('/crop-library-tokens/', payload),
  revoke: (id: number) => http.delete<CropLibraryToken>(`/crop-library-tokens/${id}/`),
};

export type {
  ApiToken,
  ApiTokenCreatePayload,
  ApiTokenCreated,
  CropLibraryToken,
  CropLibraryTokenCreatePayload,
  CropLibraryTokenCreated,
  Crop,
  Location,
  Field,
  Bed,
  BulkBedCreatePayload,
  FieldDuplicatePayload,
  FieldDuplicateResponse,
  PlantingPlan,
  PaginatedResponse,
  Supplier,
  SeedDemand,
  YoungPlantDemand,
  YieldCalendarWeek,
  NoteAttachment,
  CropHistoryEntry,
  MediaFileRef,
  PublicCrop,
  PublicCropChangeProposal,
  PublicCropDiscussionComment,
  PublicCropRemovalReason,
  PublicCropRevision,
  PublicCropDuplicateCandidate,
  CropSpecies,
  PublishPublicCropPreview,
  RemainingAreaResponse,
  BedLayoutEntry,
  FieldLayoutEntry,
  LocationLayoutsResponse,
  LocationLayoutsPayload,
  LocationBoundaryOrigin,
  CropCompanion,
  CropSupplierData,
};

export default {
  crops: cropAPI,
  cropSpecies: cropSpeciesAPI,
  notifications: notificationAPI,
  publicCrops: publicCropAPI,
  suppliers: supplierAPI,
  cropSupplierData: cropSupplierDataAPI,
  cropCompanions: cropCompanionAPI,
  beds: bedAPI,
  plantingPlans: plantingPlanAPI,
  fields: fieldAPI,
  locations: locationAPI,
  seedDemand: seedDemandAPI,
  youngPlantDemand: youngPlantDemandAPI,
  yieldCalendar: yieldCalendarAPI,
  noteAttachments: noteAttachmentAPI,
  mediaFiles: mediaFileAPI,
  layouts: layoutAPI,
  projects: projectAPI,
  feedback: feedbackAPI,
};


export const taskAPI = {
  listAll: (signal?: AbortSignal) => fetchAllPaginated<Task>('/tasks/', signal),
  get: (id: number, sourceSeason: number | null, signal?: AbortSignal) =>
    http.get<Task>(`/tasks/${id}/`, { ...seasonRequestConfig(sourceSeason), signal }),
  listForPlan: (planId: number, signal?: AbortSignal, recordSeasonId?: number) => fetchAllPaginated<Task>(
    `/tasks/?planting_plan=${planId}&across_seasons=true${recordSeasonId === undefined ? '' : `&record_season=${recordSeasonId}`}`,
    signal,
  ),
  create: (data: TaskWritePayload) => http.post<Task>('/tasks/', data),
  update: (id: number, data: TaskWritePayload, recordSeasonId?: number, sourceSeason?: number | null) => http.patch<Task>(
    `/tasks/${id}/${recordSeasonId === undefined ? '' : `?record_season=${recordSeasonId}`}`, data,
    seasonRequestConfig(sourceSeason),
  ),
  delete: (id: number, sourceSeason?: number | null) => http.delete(`/tasks/${id}/`, seasonRequestConfig(sourceSeason)),
  updateStatus: (id: number, status: TaskStatus) => http.patch<Task>(`/tasks/${id}/`, { status }),
};

export const cropTaskTemplateAPI = {
  list: (crop: number) => fetchAllPaginated<import('./types').CropTaskTemplate>(`/crop-task-templates/?crop=${crop}`),
  create: (data: import('./types').CropTaskTemplateWrite) => http.post<import('./types').CropTaskTemplate>('/crop-task-templates/', data),
  update: (id: number, data: import('./types').CropTaskTemplateWrite) => http.patch<import('./types').CropTaskTemplate>(`/crop-task-templates/${id}/`, data),
  delete: (id: number) => http.delete(`/crop-task-templates/${id}/`),
};
