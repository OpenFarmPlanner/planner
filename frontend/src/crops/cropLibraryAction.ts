import type { TFunction } from 'i18next';
import type { Crop } from '../api/types';
import { formatSpeciesChangePointer } from '../crop-library/speciesChangePointer';

/**
 * The public-library state of a crop, shown as an action in the crop detail
 * badge row and as a compact status icon per crop list row. In the badge row
 * it is one button whose label, colour, enabled state and target change with
 * context — it replaced the header overflow entry, the "Update verfügbar"
 * banner and the sync marker chip.
 */
export type CropLibraryActionKind =
  | 'publish'
  | 'speciesReview'
  | 'pullUpdate'
  | 'pushUpdate'
  | 'updateProposal'
  | 'republish'
  | 'entryWithdrawn'
  | 'entryRemoved'
  | 'entryReplaced'
  | 'updateRejected'
  | 'proposalPending'
  | 'valuesNotAccepted'
  | 'upToDate';

export interface CropLibraryAction {
  kind: CropLibraryActionKind;
  /**
   * How the state presents itself: an action `button`, or a passive status
   * `chip` for the states that offer no work to do.
   */
  variant: 'button' | 'chip';
  /** i18n key under the `library` namespace for the button label. */
  labelKey: string;
  /** The `count` of a pluralized label. */
  labelCount?: number;
  /**
   * MUI colour: `primary` (green) for publish/push, `info` (blue) for a pull or
   * the "Aktuell" chip, `default` for the neutral status chips.
   */
  color: 'primary' | 'info' | 'default';
  /**
   * The control exists but is currently unavailable (species under moderation)
   * — it renders greyed out. A passive status like "Aktuell" is not "disabled":
   * it offers no action in the first place.
   */
  disabled: boolean;
  /** i18n key under `library` for the explanatory tooltip, or null when there is none. */
  tooltipKey: string | null;
  /**
   * `publish` opens the publishing wizard (it already routes an owned-entry
   * update through its own flow); `diff` opens the pull diff/apply dialog;
   * `null` when the button is inert.
   */
  trigger: CropLibraryTrigger | null;
}

/** The destination a library action opens: publishing wizard, pull diff, or My contributions. */
export type CropLibraryTrigger = 'publish' | 'diff' | 'contributions' | 'speciesReview';

export interface CropLibrarySyncFlags {
  /** An undecided library update exists. */
  hasOpenUpdate: boolean;
  /** The pending library version was explicitly declined. */
  isRejected: boolean;
}

/**
 * The two pull-side flags straight from the serialized crop. The detail
 * page's `usePublicCropUpdate` controller exposes the same values; list rows
 * that hold no controller read them here.
 */
export function readCropLibrarySyncFlags(crop: Crop | null | undefined): CropLibrarySyncFlags {
  return {
    hasOpenUpdate: Boolean(crop?.public_update_available),
    isRejected: Boolean(crop?.public_update_rejected),
  };
}

/**
 * Resolves the library state of a crop. Shared by the detail badge row's
 * `CropLibraryActionButton` and the crop list's `CropLibraryStatusIcon`, so
 * both always show the same state. Priority order (first match wins):
 *
 * 1. Not connected to any public entry:
 *    - If the user has an active pending new-publish draft for this crop and
 *      local edits since submitting it (`public_change_proposal_has_updates`)
 *      -> `updateProposal` (updates the single pending draft).
 *    - If the user has a pending new-publish draft without newer local edits
 *      -> `proposalPending` chip linking to My contributions.
 *    - Otherwise -> `publish`.
 * 1a. The library moved or withdrew the linked entry in a crop species change
 *    and the project has not decided yet (`library_species_review`, #2762)
 *    -> a button opening the crop species review. Ranked before every other
 *    linked state: a library update would not change the crop species, and a
 *    split's withdrawn entry is what the review resolves.
 * 1b. A committed crop species change withdrew the linked entry and the
 *    project decided on the crop (`source_public_crop_replaced_by`, #2762)
 *    -> an `entryReplaced` status chip whose tooltip names the successors
 *    ("split into X and Y"). Ranked like the removed chip it replaces.
 * 1c. The linked entry is withdrawn or removed (`public_publish_blocked_reason`
 *    `entry_withdrawn` / `entry_removed`; the link is kept because both are
 *    restorable) -> a status chip only. Ranked before every push and pull case:
 *    neither is possible against an unpublished entry.
 * 2. The library is ahead and undecided (`public_update_available`) -> pull.
 *    Wins over any push offer: while the library is ahead, a push is never
 *    offered at the same time.
 * 2b. The pending version was explicitly declined (`public_update_rejected`)
 *    -> no button at all, only a neutral "Update abgelehnt" status chip. The
 *    decision is stored per public version, so the pull button comes back on
 *    its own once the entry changes again; the chip stays clickable so the
 *    same diff can still be reopened and applied after a change of mind. This
 *    case sits above the push cases on purpose: pushing a declined copy would
 *    silently undo the very change the user declined.
 * 2c. The user's own contribution to the entry waits in the moderation queue
 *    (`public_change_proposal_pending`):
 *    - If the crop has newer local changes beyond the pending proposal
 *      (`public_change_proposal_has_updates`) and publishing is not blocked
 *      -> `updateProposal` (detail view shows BOTH the update button and the
 *      "Vorschlag in Prüfung" chip so the contributor can refine the single
 *      pending proposal without creating a duplicate, #2416).
 *    - Otherwise -> neutral "Vorschlag in Prüfung" chip linking to My
 *      contributions (including when local values were reverted to match the
 *      library, so the pending proposal stays reachable to withdraw).
 * 3./4. Connected (own entry or imported) with local changes to contribute
 *    -> push. `public_publish_blocked_reason` is `null` exactly then; the
 *    `update_pending` reason always coincides with case 2 and is handled there.
 * 4b. Every open difference is a value a moderator did not accept
 *    (`values_not_accepted`, #3232) -> a neutral "{n} Werte nicht übernommen"
 *    chip opening the sync dialog, where each value can be kept locally,
 *    replaced or proposed again.
 * 5. Connected, nothing pending and nothing to contribute -> a plain "Aktuell"
 *    status chip, not a button (there is no action to offer).
 *
 * A crop species still awaiting moderation freezes library sync, so cases 2-4b
 * render disabled with the existing "proposal under review" tooltip instead.
 */
export function resolveCropLibraryAction(
  crop: Crop | null | undefined,
  controller: CropLibrarySyncFlags = readCropLibrarySyncFlags(crop),
): CropLibraryAction {
  const linked = Boolean(crop?.owned_public_crop_id || crop?.source_public_crop);
  const speciesPending = Boolean(crop?.public_crop_species_pending);
  const frozenTooltipKey = speciesPending ? 'badges.speciesPendingTooltip' : null;

  if (!linked) {
    if (crop?.public_change_proposal_pending) {
      if (crop.public_change_proposal_has_updates) {
        return {
          kind: 'updateProposal',
          variant: 'button',
          labelKey: 'libraryAction.updateProposal',
          color: 'primary',
          disabled: speciesPending,
          tooltipKey: frozenTooltipKey ?? 'libraryAction.updateProposalTooltip',
          trigger: speciesPending ? null : 'publish',
        };
      }
      return {
        kind: 'proposalPending',
        variant: 'chip',
        labelKey: 'libraryAction.proposalPending',
        color: 'default',
        disabled: false,
        tooltipKey: 'libraryAction.proposalPendingTooltip',
        trigger: 'contributions',
      };
    }
    return {
      kind: 'publish',
      variant: 'button',
      labelKey: 'libraryAction.publish',
      color: 'primary',
      disabled: false,
      tooltipKey: 'libraryAction.publishTooltip',
      trigger: 'publish',
    };
  }

  if (crop?.library_species_review) {
    return {
      kind: 'speciesReview',
      variant: 'button',
      labelKey: 'libraryAction.speciesReview',
      color: 'info',
      disabled: false,
      tooltipKey: 'libraryAction.speciesReviewTooltip',
      trigger: 'speciesReview',
    };
  }

  if (crop?.source_public_crop_replaced_by) {
    return {
      kind: 'entryReplaced',
      variant: 'chip',
      labelKey: 'libraryAction.entryReplaced',
      color: 'default',
      disabled: false,
      tooltipKey: 'libraryAction.entryReplacedTooltip',
      trigger: null,
    };
  }

  const blockedReason = crop?.public_publish_blocked_reason;
  if (blockedReason === 'entry_withdrawn' && crop?.can_republish_public_crop) {
    // The contributor's own withdrawal is reversible by publishing again — a
    // button like any other push, so it freezes under species moderation the
    // same way `pushUpdate` below does.
    return {
      kind: 'republish',
      variant: 'button',
      labelKey: 'libraryAction.republish',
      color: 'primary',
      disabled: speciesPending,
      tooltipKey: frozenTooltipKey ?? 'libraryAction.republishTooltip',
      trigger: speciesPending ? null : 'publish',
    };
  }
  if (blockedReason === 'entry_withdrawn' || blockedReason === 'entry_removed') {
    const withdrawn = blockedReason === 'entry_withdrawn';
    return {
      kind: withdrawn ? 'entryWithdrawn' : 'entryRemoved',
      variant: 'chip',
      labelKey: withdrawn ? 'libraryAction.entryWithdrawn' : 'libraryAction.entryRemoved',
      color: 'default',
      disabled: false,
      tooltipKey: 'libraryAction.entryUnavailableTooltip',
      trigger: null,
    };
  }

  if (controller.hasOpenUpdate) {
    return {
      kind: 'pullUpdate',
      variant: 'button',
      labelKey: 'libraryAction.pullUpdate',
      color: 'info',
      disabled: speciesPending,
      tooltipKey: frozenTooltipKey ?? 'libraryAction.pullUpdateTooltip',
      trigger: speciesPending ? null : 'diff',
    };
  }

  if (controller.isRejected) {
    return {
      kind: 'updateRejected',
      variant: 'chip',
      labelKey: 'publicUpdate.markerRejectedLabel',
      color: 'default',
      disabled: speciesPending,
      tooltipKey: frozenTooltipKey ?? 'publicUpdate.markerRejectedTooltip',
      trigger: speciesPending ? null : 'diff',
    };
  }

  if (crop?.public_change_proposal_pending) {
    if (crop.public_publish_blocked_reason == null && crop.public_change_proposal_has_updates) {
      return {
        kind: 'updateProposal',
        variant: 'button',
        labelKey: 'libraryAction.updateProposal',
        color: 'primary',
        disabled: speciesPending,
        tooltipKey: frozenTooltipKey ?? 'libraryAction.updateProposalTooltip',
        trigger: speciesPending ? null : 'publish',
      };
    }
    return {
      kind: 'proposalPending',
      variant: 'chip',
      labelKey: 'libraryAction.proposalPending',
      color: 'default',
      disabled: false,
      tooltipKey: 'libraryAction.proposalPendingTooltip',
      trigger: 'contributions',
    };
  }

  if (crop?.public_publish_blocked_reason == null) {
    return {
      kind: 'pushUpdate',
      variant: 'button',
      labelKey: 'libraryAction.pushUpdate',
      color: 'primary',
      disabled: speciesPending,
      tooltipKey: frozenTooltipKey ?? 'libraryAction.pushUpdateTooltip',
      trigger: speciesPending ? null : 'publish',
    };
  }

  if (crop.public_publish_blocked_reason === 'values_not_accepted') {
    return {
      kind: 'valuesNotAccepted',
      variant: 'chip',
      labelKey: 'libraryAction.valuesNotAccepted',
      labelCount: crop.public_not_accepted_count ?? 0,
      color: 'default',
      disabled: speciesPending,
      tooltipKey: frozenTooltipKey ?? 'libraryAction.valuesNotAcceptedTooltip',
      trigger: speciesPending ? null : 'publish',
    };
  }

  return {
    kind: 'upToDate',
    variant: 'chip',
    labelKey: 'publicUpdate.markerUpToDateLabel',
    color: 'info',
    disabled: false,
    tooltipKey: 'publicUpdate.markerUpToDateTooltip',
    trigger: null,
  };
}

/** The localized label of a resolved action. */
export function resolveCropLibraryLabel(action: CropLibraryAction, t: TFunction<'crops'>): string {
  return t(`library.${action.labelKey}`, { count: action.labelCount });
}

/**
 * The tooltip of a resolved action. A replaced entry leads with where it went
 * ("The entry was split into X and Y."), the other states use their own text.
 */
export function resolveCropLibraryTooltip(
  action: CropLibraryAction,
  crop: Crop | null | undefined,
  t: TFunction<'crops'>,
): string {
  const base = action.tooltipKey ? t(`library.${action.tooltipKey}`) : '';
  const pointer = action.kind === 'entryReplaced' ? crop?.source_public_crop_replaced_by : null;
  return pointer ? `${formatSpeciesChangePointer(pointer, t)} ${base}` : base;
}

/** What a crop list row shows and announces about a crop's library state. */
export function resolveCropLibraryStatus(crop: Crop, t: TFunction<'crops'>) {
  const action = resolveCropLibraryAction(crop);
  return {
    action,
    visual: resolveCropLibraryStatusVisual(action),
    tooltip: resolveCropLibraryTooltip(action, crop, t) || resolveCropLibraryLabel(action, t),
  };
}

/** How the crop list's compact status icon presents a resolved action. */
export type CropLibraryStatusVisual =
  | 'notLinked'
  | 'upToDate'
  | 'push'
  | 'pull'
  | 'rejected'
  | 'notAccepted'
  | 'unavailable'
  | 'pending';

/** A species under moderation freezes every action it touches into one "pending" look. */
export function resolveCropLibraryStatusVisual(action: CropLibraryAction): CropLibraryStatusVisual {
  if (action.disabled) {
    return 'pending';
  }
  switch (action.kind) {
    case 'publish':
      return 'notLinked';
    case 'pullUpdate':
    case 'speciesReview':
      return 'pull';
    case 'pushUpdate':
    case 'updateProposal':
      return 'push';
    case 'updateRejected':
      return 'rejected';
    case 'valuesNotAccepted':
      return 'notAccepted';
    case 'entryWithdrawn':
    case 'entryRemoved':
    case 'entryReplaced':
      return 'unavailable';
    case 'republish':
      return 'push';
    case 'proposalPending':
      return 'pending';
    case 'upToDate':
      return 'upToDate';
  }
}

/**
 * Whether "Verknüpfung aufheben" is offered. The backend decides
 * (`can_unlink_public_crop` is computed by the same predicate the
 * `unlink-public-crop` endpoint uses); there is deliberately no frontend rule.
 */
export function canUnlinkPublicCrop(crop: Crop | null | undefined): boolean {
  return crop?.can_unlink_public_crop === true;
}
