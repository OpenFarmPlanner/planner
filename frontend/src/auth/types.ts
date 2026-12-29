import type { UnitSystem } from '../utils/measurementConversion';

export interface ProjectMembershipInfo {
  project_id: number;
  project_name: string;
  project_region?: ProjectRegion;
  project_default_currency?: string;
  project_unit_system?: UnitSystem;
  project_default_bed_length_m?: number | null;
  project_default_bed_width_m?: number | null;
  role: 'admin' | 'member';
  is_demo_project?: boolean;
}

export type ProjectRegion = 'germany' | 'austria' | 'switzerland';

/** One version's change to a document the user is asked to accept. */
export interface ConsentChange {
  id: string;
  /** Consent version (YYYY-MM-DD). */
  version: string;
  title: string | null;
  summary: string;
  details: string | null;
}

/** Keyed by document; a document without a summary is absent. */
export interface ConsentChangesResponse {
  changes: Record<string, ConsentChange[]>;
}

export interface AuthUser {
  id: number;
  email: string;
  display_name: string;
  display_label: string;
  public_display_name: string;
  is_active: boolean;
  is_staff?: boolean;
  is_superuser?: boolean;
  default_project_id: number | null;
  last_project_id: number | null;
  resolved_project_id: number | null;
  needs_project_selection: boolean;
  memberships: ProjectMembershipInfo[];
  account_pending_deletion: boolean;
  scheduled_deletion_at: string | null;
  /** Document keys (e.g. "terms") whose current version this user has not yet accepted. */
  pending_consents: string[];
  /** Whether the user accepted the current public-library contribution terms. */
  public_library_terms_accepted: boolean;
  /** Whether the user may review public crop library moderation queues. */
  is_public_library_moderator?: boolean;
  /** Server-wide: risk-based crop-library contributions and contributor trust are active (#2419). */
  crop_library_contributor_trust_enabled?: boolean;
  is_guest_demo: boolean;
  guest_demo_session_id: number | null;
  /** False for accounts that sign in only through Google/Microsoft. */
  has_password: boolean;
  /** Personal UI language: 'auto' (follow the browser) or a supported language code. */
  ui_language?: string;
  /** Shared state of the inline table edit hint, the same for every table and device. */
  table_edit_hint?: TableEditHintState;
  task_drag_hint_done?: boolean;
  account_hints?: AccountHintsState;
  /** The privacy information notice still to show this account, or null. */
}

export type DismissibleAccountHint =
  | 'table-context-menu-mouse' | 'table-context-menu-touch'
  | 'graphic-context-menu-mouse' | 'graphic-context-menu-touch'
  | 'graphic-optional-planning' | 'graphic-plant-placement' | 'shortcut-discovery';

export type AccountHintId = DismissibleAccountHint | 'table-edit' | 'task-drag';

export interface AccountHintsState {
  generation: number;
  retired: DismissibleAccountHint[];
  table_edit: TableEditHintState;
  task_drag_done: boolean;
}

export type AccountHintEvent =
  | { event: 'used' | 'dismissed'; hint: AccountHintId }
  | { event: 'shown'; hint: 'table-edit'; display_id: string };

export interface TableEditHintState {
  /** True once the user edited a cell the spreadsheet way or dismissed the hint. */
  done: boolean;
  shown_count: number;
}

export type TableEditHintEvent = 'shown' | 'edited' | 'dismissed';

export interface AuthenticatedMeResponse extends AuthUser {
  authenticated: true;
}

export interface AnonymousMeResponse {
  authenticated: false;
}

export type MeResponse = AuthenticatedMeResponse | AnonymousMeResponse;

export interface ProjectSwitchResponse {
  detail: string;
  project_id: number;
  resolved_project_id: number | null;
  last_project_id: number | null;
  default_project_id: number | null;
}

export interface AccountDeleteResponse {
  detail: string;
  scheduled_deletion_at: string;
}

export interface AccountActionResponse {
  detail: string;
}
