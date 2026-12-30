import type { TFunction } from 'i18next';
import { describe, expect, it } from 'vitest';
import type { Crop, CropSpeciesChangePointer } from '../api/types';
import {
  canUnlinkPublicCrop,
  resolveCropLibraryAction,
  resolveCropLibraryLabel,
  resolveCropLibraryStatusVisual,
  resolveCropLibraryTooltip,
} from '../crops/cropLibraryAction';
import i18n from '../i18n';

const openUpdate = { hasOpenUpdate: true, isRejected: false };
const rejectedUpdate = { hasOpenUpdate: false, isRejected: true };
const inSync = { hasOpenUpdate: false, isRejected: false };

const crop = (over: Partial<Crop> = {}): Crop => ({
  name: 'Tomate',
  variety: 'Roma',
  is_modified_from_source: false,
  ...over,
});

describe('resolveCropLibraryAction', () => {
  it('a library crop species change waiting for review takes precedence (#2762)', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        library_species_review: true,
        public_update_available: true,
        public_publish_blocked_reason: 'entry_removed',
      }),
      openUpdate,
    );
    expect(action).toMatchObject({
      kind: 'speciesReview',
      labelKey: 'libraryAction.speciesReview',
      tooltipKey: 'libraryAction.speciesReviewTooltip',
      trigger: 'speciesReview',
    });
    expect(resolveCropLibraryStatusVisual(action)).toBe('pull');
  });

  it('ignores the review flag on a crop without library link', () => {
    expect(resolveCropLibraryAction(crop({ library_species_review: true }), inSync).kind).not.toBe('speciesReview');
  });

  it('state 2c: an own proposal under review replaces the push with a status chip', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        is_modified_from_source: true,
        public_publish_blocked_reason: null,
        public_change_proposal_pending: true,
      }),
      inSync,
    );
    expect(action).toMatchObject({
      kind: 'proposalPending',
      variant: 'chip',
      labelKey: 'libraryAction.proposalPending',
      tooltipKey: 'libraryAction.proposalPendingTooltip',
      disabled: false,
      trigger: 'contributions',
    });
    expect(resolveCropLibraryStatusVisual(action)).toBe('pending');
  });

  it('a pending proposal does not hide a newer library version to pull', () => {
    const action = resolveCropLibraryAction(
      crop({ source_public_crop: 9, public_update_available: true, public_change_proposal_pending: true }),
      openUpdate,
    );
    expect(action.kind).toBe('pullUpdate');
  });

  it('resolves to "Aktuell" after a sync left nothing to pull or push', () => {
    // What `public-sync` returns once every difference was decided and pushed live.
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        source_public_version: 7,
        is_modified_from_source: false,
        public_update_available: false,
        public_update_rejected: false,
        public_publish_blocked_reason: 'no_local_changes',
        public_change_proposal_pending: false,
      }),
    );
    expect(action).toMatchObject({ kind: 'upToDate', variant: 'chip' });
  });

  it('state 1: not linked to any public entry -> publish', () => {
    const action = resolveCropLibraryAction(crop({ crop_species: 3 }), inSync);
    expect(action).toMatchObject({
      kind: 'publish',
      labelKey: 'libraryAction.publish',
      color: 'primary',
      disabled: false,
      tooltipKey: 'libraryAction.publishTooltip',
      trigger: 'publish',
    });
  });

  it('state 2: library is ahead -> pull, blue, opens the diff', () => {
    const action = resolveCropLibraryAction(
      crop({ source_public_crop: 9, public_update_available: true }),
      openUpdate,
    );
    expect(action).toMatchObject({
      kind: 'pullUpdate',
      labelKey: 'libraryAction.pullUpdate',
      color: 'info',
      disabled: false,
      tooltipKey: 'libraryAction.pullUpdateTooltip',
      trigger: 'diff',
    });
  });

  it('state 2b: a declined version drops the button for a clickable status chip', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        owned_public_crop_id: 9,
        owned_public_crop_role: 'contributor',
        public_update_available: false,
        public_update_rejected: true,
        public_publish_blocked_reason: 'update_rejected',
      }),
      rejectedUpdate,
    );
    expect(action).toMatchObject({
      kind: 'updateRejected',
      variant: 'chip',
      labelKey: 'publicUpdate.markerRejectedLabel',
      color: 'default',
      disabled: false,
      tooltipKey: 'publicUpdate.markerRejectedTooltip',
      trigger: 'diff',
    });
  });

  it('state 2b wins over a push offer, so a decline is never silently undone', () => {
    // An imported (not owned) copy reports no publish block, which would
    // otherwise offer "Bibliothek aktualisieren" right after a decline.
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        owned_public_crop_role: null,
        is_modified_from_source: true,
        public_update_available: false,
        public_update_rejected: true,
        public_publish_blocked_reason: null,
      }),
      rejectedUpdate,
    );
    expect(action.kind).toBe('updateRejected');
  });

  it('state 2: a new public version after a decline brings the pull button back', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        public_update_available: true,
        public_update_rejected: false,
      }),
      openUpdate,
    );
    expect(action).toMatchObject({ kind: 'pullUpdate', variant: 'button', trigger: 'diff' });
  });

  it('freezes the declined chip into an inert one while the species is under review', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        public_update_rejected: true,
        public_crop_species_pending: true,
      }),
      rejectedUpdate,
    );
    expect(action).toMatchObject({
      kind: 'updateRejected',
      disabled: true,
      tooltipKey: 'badges.speciesPendingTooltip',
      trigger: null,
    });
  });

  it('state 2 wins over a push offer: local changes AND library ahead -> pull', () => {
    const action = resolveCropLibraryAction(
      crop({
        owned_public_crop_id: 9,
        owned_public_crop_role: 'contributor',
        public_update_available: true,
        public_publish_blocked_reason: null,
        is_modified_from_source: true,
      }),
      openUpdate,
    );
    expect(action.kind).toBe('pullUpdate');
  });

  it('state 3: own entry with local changes -> push, green', () => {
    const action = resolveCropLibraryAction(
      crop({
        owned_public_crop_id: 9,
        owned_public_crop_role: 'contributor',
        public_publish_blocked_reason: null,
      }),
      inSync,
    );
    expect(action).toMatchObject({
      kind: 'pushUpdate',
      labelKey: 'libraryAction.pushUpdate',
      color: 'primary',
      disabled: false,
      tooltipKey: 'libraryAction.pushUpdateTooltip',
      trigger: 'publish',
    });
  });

  it('state 4: imported (not owned) with local changes -> same push', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        owned_public_crop_role: null,
        is_modified_from_source: true,
        public_publish_blocked_reason: null,
      }),
      inSync,
    );
    expect(action).toMatchObject({ kind: 'pushUpdate', trigger: 'publish', color: 'primary' });
  });

  it('state 5: linked, nothing pending, nothing to contribute -> "Aktuell" status', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        public_publish_blocked_reason: 'no_local_changes',
      }),
      inSync,
    );
    expect(action).toMatchObject({
      kind: 'upToDate',
      labelKey: 'publicUpdate.markerUpToDateLabel',
      tooltipKey: 'publicUpdate.markerUpToDateTooltip',
      trigger: null,
      // A passive status, not a disabled control: nothing is greyed out.
      disabled: false,
    });
  });

  it('state 5: an imported copy that matches its source (version-only bump) -> "Aktuell"', () => {
    // The backend reports no_local_changes for an imported, not-owned copy
    // whose content equals its public source, and does not flag an update for
    // a bump with no compared-field change.
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        is_modified_from_source: true,
        public_update_available: false,
        public_publish_blocked_reason: 'no_local_changes',
      }),
      inSync,
    );
    expect(action.kind).toBe('upToDate');
    expect(action.trigger).toBeNull();
  });

  it('freezes the button while the crop species is still under moderation', () => {
    const pull = resolveCropLibraryAction(
      crop({ source_public_crop: 9, public_update_available: true, public_crop_species_pending: true }),
      openUpdate,
    );
    expect(pull).toMatchObject({
      kind: 'pullUpdate',
      disabled: true,
      tooltipKey: 'badges.speciesPendingTooltip',
      trigger: null,
    });

    const push = resolveCropLibraryAction(
      crop({
        owned_public_crop_id: 9,
        owned_public_crop_role: 'contributor',
        public_publish_blocked_reason: null,
        public_crop_species_pending: true,
      }),
      inSync,
    );
    expect(push).toMatchObject({ kind: 'pushUpdate', disabled: true, trigger: null });
  });
});

describe('republishing an own withdrawn entry', () => {
  it('offers "Wieder veröffentlichen" as a push button, ranked before pull states', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        public_publish_blocked_reason: 'entry_withdrawn',
        can_republish_public_crop: true,
      }),
      openUpdate,
    );
    expect(action).toMatchObject({
      kind: 'republish',
      variant: 'button',
      labelKey: 'libraryAction.republish',
      tooltipKey: 'libraryAction.republishTooltip',
      trigger: 'publish',
      disabled: false,
    });
  });

  it('a removed entry is never republishable by the user', () => {
    const action = resolveCropLibraryAction(
      crop({ source_public_crop: 9, public_publish_blocked_reason: 'entry_removed', can_republish_public_crop: true }),
      inSync,
    );
    expect(action.kind).toBe('entryRemoved');
  });

  it('freezes like every other push while the crop species is still under moderation', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        public_publish_blocked_reason: 'entry_withdrawn',
        can_republish_public_crop: true,
        public_crop_species_pending: true,
      }),
      openUpdate,
    );
    expect(action).toMatchObject({
      kind: 'republish',
      disabled: true,
      tooltipKey: 'badges.speciesPendingTooltip',
      trigger: null,
    });
  });
});

describe('unpublished linked entry', () => {
  it.each([
    ['entry_withdrawn', 'entryWithdrawn', 'libraryAction.entryWithdrawn'],
    ['entry_removed', 'entryRemoved', 'libraryAction.entryRemoved'],
  ] as const)('%s ranks before push and pull as a bare status chip', (reason, kind, labelKey) => {
    const action = resolveCropLibraryAction(
      crop({ source_public_crop: 9, public_publish_blocked_reason: reason, is_modified_from_source: true }),
      openUpdate,
    );
    expect(action).toMatchObject({
      kind,
      variant: 'chip',
      labelKey,
      tooltipKey: 'libraryAction.entryUnavailableTooltip',
      trigger: null,
      disabled: false,
    });
    expect(resolveCropLibraryStatusVisual(action)).toBe('unavailable');
  });
});

describe('entry replaced by a crop species change (#2762)', () => {
  const pointer: CropSpeciesChangePointer = {
    change_id: 4,
    change_type: 'split',
    committed_at: '2026-12-21T10:00:00Z',
    successors: [
      { crop_species_id: 1, display_name: 'Kopfsalat', public_crop_id: 11 },
      { crop_species_id: 2, display_name: 'Römersalat', public_crop_id: null },
    ],
  };
  const replaced = crop({
    source_public_crop: 9,
    public_publish_blocked_reason: 'entry_removed',
    source_public_crop_replaced_by: pointer,
    is_modified_from_source: true,
  });

  it('shows a replaced chip instead of the removed one', () => {
    const action = resolveCropLibraryAction(replaced, openUpdate);
    expect(action).toMatchObject({
      kind: 'entryReplaced',
      variant: 'chip',
      labelKey: 'libraryAction.entryReplaced',
      tooltipKey: 'libraryAction.entryReplacedTooltip',
      trigger: null,
      disabled: false,
    });
    expect(resolveCropLibraryStatusVisual(action)).toBe('unavailable');
  });

  it('still opens the review while the project has not decided', () => {
    const action = resolveCropLibraryAction({ ...replaced, library_species_review: true }, openUpdate);
    expect(action.kind).toBe('speciesReview');
  });

  it('names the successors in the tooltip', async () => {
    await i18n.changeLanguage('de');
    const t = i18n.getFixedT('de', 'crops') as TFunction<'crops'>;
    const action = resolveCropLibraryAction(replaced, openUpdate);
    expect(resolveCropLibraryTooltip(action, replaced, t)).toBe(
      'Der Eintrag wurde in Kopfsalat und Römersalat aufgeteilt. '
        + 'Er ist nicht mehr in der Kulturbibliothek; du kannst die Verknüpfung aufheben.',
    );
    const removed = resolveCropLibraryAction(
      crop({ source_public_crop: 9, public_publish_blocked_reason: 'entry_removed' }),
      openUpdate,
    );
    expect(resolveCropLibraryTooltip(removed, replaced, t)).toBe(
      t('library.libraryAction.entryUnavailableTooltip'),
    );
  });
});

describe('canUnlinkPublicCrop', () => {
  it('follows the backend flag and nothing else', () => {
    expect(canUnlinkPublicCrop(crop({ source_public_crop: 9, can_unlink_public_crop: true }))).toBe(true);
    expect(canUnlinkPublicCrop(crop({
      source_public_crop: 9,
      can_unlink_public_crop: false,
      unlink_public_crop_blocked_reason: 'crop_link_owned',
    }))).toBe(false);
    expect(canUnlinkPublicCrop(crop({ source_public_crop: 9 }))).toBe(false);
    expect(canUnlinkPublicCrop(null)).toBe(false);
  });

  it('an unlinked crop resolves to "In Bibliothek teilen" again', () => {
    const unlinked = crop({
      source_public_crop: null,
      source_public_version: null,
      derived_from_public_crop: 9,
      origin_type: 'imported',
      public_publish_blocked_reason: null,
    });
    expect(resolveCropLibraryAction(unlinked)).toMatchObject({ kind: 'publish', trigger: 'publish' });
  });
});

describe('pending proposal with newer local edits (#2416)', () => {
  it('offers updateProposal when a linked crop has newer local changes beyond its pending proposal', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        public_publish_blocked_reason: null,
        public_change_proposal_pending: true,
        public_change_proposal_has_updates: true,
      }),
      inSync,
    );
    expect(action).toMatchObject({
      kind: 'updateProposal',
      variant: 'button',
      labelKey: 'libraryAction.updateProposal',
      tooltipKey: 'libraryAction.updateProposalTooltip',
      trigger: 'publish',
      disabled: false,
    });
    expect(resolveCropLibraryStatusVisual(action)).toBe('push');
  });

  it('keeps the proposalPending chip reachable even when local values match the library again', () => {
    const action = resolveCropLibraryAction(
      crop({
        source_public_crop: 9,
        public_publish_blocked_reason: 'no_changes',
        public_change_proposal_pending: true,
        public_change_proposal_has_updates: false,
      }),
      inSync,
    );
    expect(action).toMatchObject({
      kind: 'proposalPending',
      variant: 'chip',
      trigger: 'contributions',
    });
  });

  it('handles unlinked crops with a pending new-publish draft', () => {
    const unchangedDraft = resolveCropLibraryAction(
      crop({
        public_change_proposal_pending: true,
        public_change_proposal_has_updates: false,
      }),
      inSync,
    );
    expect(unchangedDraft).toMatchObject({
      kind: 'proposalPending',
      variant: 'chip',
      trigger: 'contributions',
    });

    const editedDraft = resolveCropLibraryAction(
      crop({
        public_change_proposal_pending: true,
        public_change_proposal_has_updates: true,
      }),
      inSync,
    );
    expect(editedDraft).toMatchObject({
      kind: 'updateProposal',
      variant: 'button',
      trigger: 'publish',
    });
  });

  describe('state 4b: values a moderator did not accept (#3232)', () => {
    const notAccepted = crop({
      source_public_crop: 9,
      is_modified_from_source: true,
      public_publish_blocked_reason: 'values_not_accepted',
      public_not_accepted_count: 2,
    });

    it('shows a neutral chip with the count that opens the sync dialog', async () => {
      const action = resolveCropLibraryAction(notAccepted);

      expect(action).toMatchObject({
        kind: 'valuesNotAccepted', variant: 'chip', color: 'default', disabled: false, trigger: 'publish',
      });
      expect(resolveCropLibraryStatusVisual(action)).toBe('notAccepted');
      await i18n.changeLanguage('de');
      const t = i18n.getFixedT('de', 'crops') as unknown as TFunction<'crops'>;
      expect(resolveCropLibraryLabel(action, t)).toBe('2 Werte nicht übernommen');
      const single = resolveCropLibraryAction({ ...notAccepted, public_not_accepted_count: 1 });
      expect(resolveCropLibraryLabel(single, t)).toBe('1 Wert nicht übernommen');
    });

    it.each([
      ['a library update', { public_update_available: true }, 'pullUpdate'],
      ['a declined library update', { public_update_rejected: true }, 'updateRejected'],
      ['a proposal under review', { public_change_proposal_pending: true }, 'proposalPending'],
      ['new local changes', { public_publish_blocked_reason: null }, 'pushUpdate'],
    ] as const)('ranks after %s', (_state, over, kind) => {
      expect(resolveCropLibraryAction({ ...notAccepted, ...over }).kind).toBe(kind);
    });

    it('is frozen while the crop species is under review', () => {
      expect(resolveCropLibraryAction({ ...notAccepted, public_crop_species_pending: true })).toMatchObject({
        kind: 'valuesNotAccepted', disabled: true, trigger: null, tooltipKey: 'badges.speciesPendingTooltip',
      });
    });
  });
});
