/**
 * Turns a stored notification into what the UI shows and where it links.
 *
 * The backend deliberately ships `notification_type` + `context` instead of a
 * ready-made sentence (its own `message` field stays English for the admin and
 * non-UI consumers), so the localized text is assembled here.
 */

import type { TFunction } from 'i18next';
import { getActiveUnitSystem } from '../utils/activeUnitSystem';
import { createMeasurements } from '../utils/measurements';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import type { AppNotification, PublicCropFieldChange } from '../api/types';
import { formatPublicCropFieldChanges } from '../crop-library/components/publicCropLibrary/formatters';
import { MODERATION_PAGE_PATH, moderationTabPath } from '../crop-library/moderationTabs';
import { MODERATOR_ROLE_SETTINGS_PATH } from '../crop-library/moderatorRole';
import { ACCOUNT_SETTINGS_PATH } from '../components/settings/settingsSearchEntries';
import { getCropFieldLabel } from '../pages/cropsHistoryUtils';
import { SPECIES_REVIEW_PARAM } from '../crops/speciesReview/speciesReviewModel';
import { formatCalendarDate } from '../utils/dateFormat';

const activeMeasurements = (t: TFunction) => (
  createMeasurements(getActiveUnitSystem(), getActiveFormattingLocale(), t)
);

/**
 * `context`, with any `changed_fields` diff rendered into a `changes` string.
 *
 * i18next interpolates scalars, not arrays of objects, so a notification that
 * wants to name the changes inline needs them pre-rendered. They go through
 * the crop library's own diff formatter (`tCrops` resolves its `crops`
 * namespace keys) rather than a second set of field labels.
 */
function buildMessageContext(
  notification: AppNotification,
  tCrops: TFunction,
): Record<string, unknown> {
  const context = withFormattedTokenExpiry(
    withAnonymousPreparer(notification, tCrops),
    notification,
  );
  const changedFields = (context as { changed_fields?: unknown }).changed_fields;
  if (!Array.isArray(changedFields) || changedFields.length === 0) {
    return context;
  }
  return {
    ...context,
    changes: formatPublicCropFieldChanges(changedFields as PublicCropFieldChange[], tCrops, activeMeasurements(tCrops)),
  };
}

/** Format an API token expiry timestamp in the reader's active locale (#3161). */
function withFormattedTokenExpiry(
  context: Record<string, unknown>,
  notification: AppNotification,
): Record<string, unknown> {
  if (notification.notification_type !== 'api_token_expiring') {
    return context;
  }
  const expiresAt = context.expires_at;
  if (typeof expiresAt !== 'string' || !expiresAt) {
    return context;
  }
  const parsed = new Date(expiresAt);
  if (Number.isNaN(parsed.getTime())) {
    return context;
  }
  return {
    ...context,
    date: formatCalendarDate(parsed),
  };
}

/**
 * A package of prepared changes names its preparer only by a chosen public
 * name (#2931); without one it reads like the queue row, "Anonym".
 */
function withAnonymousPreparer(
  notification: AppNotification,
  tCrops: TFunction,
): Record<string, unknown> {
  const context = notification.context ?? {};
  if (notification.notification_type !== 'crop_library_change_package' || context.prepared_by) {
    return context;
  }
  return { ...context, prepared_by: tCrops('library.anonymousAuthor') };
}

export function getNotificationMessage(
  notification: AppNotification,
  t: TFunction,
  tCrops: TFunction,
): string {
  // A decision notification carries its outcome in `context.status`; passing it
  // as the i18next context picks `<type>_approved` / `<type>_rejected` and falls
  // back to the neutral `<type>` key, so the raw enum is never rendered.
  const statusContext = typeof notification.context?.status === 'string' ? notification.context.status : undefined;
  return t(`messages.${notification.notification_type}`, {
    ...buildMessageContext(notification, tCrops),
    context: statusContext,
    // An unknown type must never render a raw enum value at the user; the
    // English fallback text the backend already stored is the safer default.
    defaultValue: notification.message,
  });
}

/**
 * The moderator's note on a crop-library decision (#2422), or `null` when the
 * decision came without one (and for every notification from before notes
 * were delivered). Shown verbatim: it is written in the recipient's language
 * by a person, never translated.
 */
export function getNotificationReviewNote(notification: AppNotification): string | null {
  const note = notification.context?.review_note;
  return typeof note === 'string' && note.trim() !== '' ? note : null;
}

/** Moderator messages to a contributor about their contribution (#2753). */
const CONTRIBUTION_MESSAGE_TYPES: ReadonlySet<string> = new Set([
  'public_crop_contribution_question',
  'public_crop_contribution_message',
]);

/** Notifications about one crop-library contribution, which name its kind and number. */
const CONTRIBUTION_NOTIFICATION_TYPES: ReadonlySet<string> = new Set([
  'public_crop_change_proposal_reviewed',
  'public_crop_change_proposal_closed',
  ...CONTRIBUTION_MESSAGE_TYPES,
  'public_crop_contribution_reply',
  'public_crop_contribution_internal_note',
]);

/**
 * A moderator's question or message to the contributor (#2753), or `null`.
 * Shown verbatim: written by a person, never translated.
 */
export function getNotificationModeratorMessage(notification: AppNotification): string | null {
  if (!CONTRIBUTION_MESSAGE_TYPES.has(notification.notification_type)) return null;
  const text = notification.context?.text;
  return typeof text === 'string' && text.trim() !== '' ? text : null;
}

/** The contribution id a notification is about, when its context names a valid one. */
function contributionIdOf(notification: AppNotification): string | null {
  const rawProposal: unknown = notification.context?.proposal;
  if (typeof rawProposal === 'string' && /^\d+$/.test(rawProposal.trim())) {
    return rawProposal.trim();
  }
  if (typeof rawProposal === 'number' && Number.isInteger(rawProposal) && rawProposal > 0) {
    return String(rawProposal);
  }
  return null;
}

/**
 * Which contribution a review decision is about — its kind and number — so a
 * contributor with several proposals on one entry can tell them apart. An
 * unknown kind falls back to the neutral wording; `null` for other types.
 */
export function getNotificationProposalLabel(
  notification: AppNotification,
  t: TFunction,
): string | null {
  const proposal = notification.context?.proposal;
  if (
    !CONTRIBUTION_NOTIFICATION_TYPES.has(notification.notification_type)
    || typeof proposal !== 'string'
    || proposal === ''
  ) {
    return null;
  }
  const kind = notification.context?.kind;
  return t('reviewFeedback.proposal', {
    proposal,
    context: typeof kind === 'string' ? kind : undefined,
  });
}

interface NotificationGroupOutcome {
  fields: string[];
  decision: 'accept' | 'reject';
  note?: string;
}

function isGroupOutcome(value: unknown): value is NotificationGroupOutcome {
  if (!value || typeof value !== 'object') return false;
  const { fields, decision } = value as { fields?: unknown; decision?: unknown };
  return Array.isArray(fields)
    && fields.every((field) => typeof field === 'string')
    && (decision === 'accept' || decision === 'reject');
}

/**
 * Which proposed values a field-group review took over and which it did not
 * (#2415), one line per outcome; a group with the moderator's note gets a
 * line of its own. Shared by the decision notification and the conversation
 * on the contribution (#3233). `t` reads the `notifications` namespace.
 */
export function formatGroupOutcomes(
  groups: unknown,
  t: TFunction,
  tCrops: TFunction,
): string[] {
  if (!Array.isArray(groups)) return [];
  const outcomes = groups.filter(isGroupOutcome);
  const label = (outcome: NotificationGroupOutcome): string => (
    outcome.fields.map((field) => getCropFieldLabel(field, tCrops as TFunction<'crops'>, activeMeasurements(tCrops))).join(' / ')
  );
  return (['accept', 'reject'] as const).flatMap((decision) => {
    const key = decision === 'accept' ? 'reviewFeedback.accepted' : 'reviewFeedback.rejected';
    const matching = outcomes.filter((outcome) => outcome.decision === decision);
    const withoutNote = matching.filter((outcome) => !outcome.note?.trim());
    return [
      ...(withoutNote.length > 0 ? [t(key, { fields: withoutNote.map(label).join(', ') })] : []),
      ...matching
        .filter((outcome) => outcome.note?.trim())
        .map((outcome) => t(`${key}WithNote`, { fields: label(outcome), note: outcome.note })),
    ];
  });
}

/** The field-group outcomes of a decision notification; empty for every other one. */
export function getNotificationGroupOutcomes(
  notification: AppNotification,
  t: TFunction,
  tCrops: TFunction,
): string[] {
  if (notification.notification_type !== 'public_crop_change_proposal_reviewed') return [];
  return formatGroupOutcomes(notification.context?.groups, t, tCrops);
}

/** The full notification history — where both dropdowns link to. */
export const NOTIFICATION_HISTORY_ROUTE = '/app/notifications';

/** Query parameter storing the active history filter (`unread`; omitted for `all`). */
export const NOTIFICATION_FILTER_PARAM = 'filter';

export type NotificationHistoryFilter = 'all' | 'unread';

/** Resolves the active filter from URL search params; defaults to `'all'`. */
export function resolveNotificationFilter(searchParams: URLSearchParams): NotificationHistoryFilter {
  return searchParams.get(NOTIFICATION_FILTER_PARAM) === 'unread' ? 'unread' : 'all';
}

/** Builds the history route for the given filter, keeping the default URL clean. */
export function getNotificationHistoryRoute(filter: NotificationHistoryFilter): string {
  return filter === 'unread'
    ? `${NOTIFICATION_HISTORY_ROUTE}?${NOTIFICATION_FILTER_PARAM}=unread`
    : NOTIFICATION_HISTORY_ROUTE;
}

/** In-app route for the referenced object, or `null` when there is nothing to open. */
export function getNotificationLink(notification: AppNotification): string | null {
  if (
    notification.notification_type === 'public_crop_change_proposal_reviewed'
    || notification.notification_type === 'public_crop_change_proposal_closed'
    || CONTRIBUTION_MESSAGE_TYPES.has(notification.notification_type)
  ) {
    const contributionId = contributionIdOf(notification);
    if (contributionId) {
      return `/app/crop-library?view=contributions&contributionId=${contributionId}`;
    }
  }
  // A contributor's reply or internal note opens that contribution on the moderation page (#2753, #3166).
  if (
    notification.notification_type === 'public_crop_contribution_reply'
    || notification.notification_type === 'public_crop_contribution_internal_note'
  ) {
    const contributionId = contributionIdOf(notification);
    return contributionId
      ? `${MODERATION_PAGE_PATH}?contributionId=${contributionId}`
      : MODERATION_PAGE_PATH;
  }
  // One summary per moderator, about the queue as a whole: it has no target row (#2419).
  if (notification.notification_type === 'crop_library_moderation_summary') {
    return MODERATION_PAGE_PATH;
  }
  // Proposals and access requests each have their own tab there (#2935).
  if (notification.notification_type === 'crop_species_proposal_submitted') {
    return moderationTabPath('species');
  }
  if (
    notification.notification_type === 'moderator_request_submitted'
    || notification.notification_type === 'moderator_invitation_accepted'
    || notification.notification_type === 'moderator_invitation_declined'
  ) {
    return moderationTabPath('contributors');
  }
  if (notification.notification_type === 'moderator_request_approved') {
    return MODERATION_PAGE_PATH;
  }
  // API token expiry reminders open the API tokens in account settings (#3161).
  if (
    notification.notification_type === 'api_token_expiring'
    || notification.target_type === 'api_tokens'
  ) {
    return `${ACCOUNT_SETTINGS_PATH}#api-access`;
  }
  // The invitation is answered, and the role shown, in the account settings (#2923).
  if (
    notification.notification_type === 'moderator_invitation'
    || notification.notification_type === 'moderator_request_rejected'
    || notification.notification_type === 'moderator_role_removed'
  ) {
    return MODERATOR_ROLE_SETTINGS_PATH;
  }
  // A library species change opens the project's crop species review (#2762); a
  // change linked to a single crop also selects that crop. A swap the project
  // already took over in full has nothing left to review: it opens the crops.
  if (notification.notification_type === 'crop_library_species_changed') {
    // Nothing of the change is left to review once it was applied, or undone again, automatically.
    const settled = ['applied', 'undone'].includes(String(notification.context?.status));
    const review = settled ? '' : `${SPECIES_REVIEW_PARAM}=1`;
    const params = [
      notification.target_id === null ? '' : `cropId=${notification.target_id}`,
      review,
    ].filter(Boolean).join('&');
    return params ? `/app/crops?${params}` : '/app/crops';
  }
  if (notification.target_id === null) {
    return null;
  }
  switch (notification.target_type) {
    case 'crop':
      // The project's own crop list, where the affected Sorte is selected.
      return `/app/crops?cropId=${notification.target_id}`;
    case 'public_crop':
      return `/app/crop-library?cropId=${notification.target_id}`;
    case 'crop_species':
      // Species have no detail route of their own; the library overview is the
      // closest place the decision is visible.
      return '/app/crop-library';
    case 'public_library_moderation':
      return MODERATION_PAGE_PATH;
    default:
      return null;
  }
}
