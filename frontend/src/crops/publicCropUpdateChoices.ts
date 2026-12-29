import type { CropPublicUpdate, PublicCropSyncFieldChange } from '../api/types';
import { isEmptyPublicValue } from '../crop-library/components/publicCropLibrary/formatters';
import { canKeepSyncFieldLocally, isPullBlocked, type PublicCropSyncChoices } from './publicCropSync';
import type { PublicCropUpdateDecision } from './usePublicCropUpdate';

/**
 * The choices of the "Aktualisierung aus der Bibliothek" dialog. It reviews a
 * newer library version, so it offers only the library value and "Nur lokal"
 * (pinning the project value); sharing stays in the sync dialog afterwards.
 * Every row is one differing field of the update (`changes`) or one already
 * pinned field the library changed (`pinned_changes`).
 */
export type PublicCropUpdateChoice = 'library' | 'local';

/** The pending update's rows in the shape the shared sync panel renders. */
export function buildPublicUpdateRows(update: CropPublicUpdate | null): PublicCropSyncFieldChange[] {
  const differing = (update?.changes ?? []).map<PublicCropSyncFieldChange>((change) => ({
    field: change.field,
    local_value: change.local_value,
    public_value: change.public_value,
    pushable: false,
    pinned: false,
    pinnable: change.pinnable === true,
    pin_blocked_reason: change.pin_blocked_reason ?? null,
    pull_blocked_reason: change.pull_blocked_reason ?? null,
    not_accepted: change.not_accepted === true,
    moderator_note: change.moderator_note ?? '',
  }));
  const pinned = (update?.pinned_changes ?? []).map<PublicCropSyncFieldChange>((change) => ({
    field: change.field,
    local_value: change.local_value,
    public_value: change.public_value,
    pushable: false,
    pinned: true,
    pinnable: true,
    pin_blocked_reason: null,
    pull_blocked_reason: null,
  }));
  return [...differing, ...pinned];
}

/**
 * The fields where taking the library value replaces a value of the user's own:
 * a local edit since the last update, or a value pinned on purpose. A value only
 * the library changed is not one of them.
 */
export function getPublicUpdateOwnValueFields(update: CropPublicUpdate | null): ReadonlySet<string> {
  return new Set([
    ...(update?.changes ?? []).filter((change) => change.locally_changed).map((change) => change.field),
    ...(update?.pinned_changes ?? []).map((change) => change.field),
  ]);
}

/**
 * The library value is preselected. The project value is preselected when the
 * field is already pinned, the library value is empty or a moderator did not
 * accept the project value (#3232), so confirming alone never replaces such a
 * value. A field that cannot be kept locally always takes the library side.
 */
export function getDefaultPublicUpdateChoice(change: PublicCropSyncFieldChange): PublicCropUpdateChoice {
  if (isPullBlocked(change)) return change.pinned && canKeepSyncFieldLocally(change) ? 'local' : 'library';
  if (!canKeepSyncFieldLocally(change)) return 'library';
  return change.pinned || change.not_accepted || isEmptyPublicValue(change.public_value) ? 'local' : 'library';
}

export function buildDefaultPublicUpdateChoices(rows: readonly PublicCropSyncFieldChange[]): PublicCropSyncChoices {
  return Object.fromEntries(rows.map((row) => [row.field, getDefaultPublicUpdateChoice(row)]));
}

function resolveChoice(row: PublicCropSyncFieldChange, choices: PublicCropSyncChoices): PublicCropUpdateChoice {
  return choices[row.field] === 'local' && canKeepSyncFieldLocally(row) ? 'local' : 'library';
}

export interface PublicCropUpdateSelection {
  /** Fields taking the library value (a released pin counts). */
  libraryFields: string[];
  /** Fields staying local, already pinned ones included. */
  localFields: string[];
  /** Fields skipped because the library value cannot be pulled (e.g. out of range). */
  skippedFields: string[];
  /** Library values that replace a value of the user's own. */
  replacedOwnCount: number;
}

export function splitPublicUpdateChoices(
  rows: readonly PublicCropSyncFieldChange[],
  choices: PublicCropSyncChoices,
  ownValueFields: ReadonlySet<string>,
): PublicCropUpdateSelection {
  const libraryFields: string[] = [];
  const localFields: string[] = [];
  const skippedFields: string[] = [];
  rows.forEach((row) => {
    if (resolveChoice(row, choices) === 'local') {
      localFields.push(row.field);
    } else if (isPullBlocked(row)) {
      skippedFields.push(row.field);
    } else {
      libraryFields.push(row.field);
    }
  });
  return {
    libraryFields,
    localFields,
    skippedFields,
    replacedOwnCount: libraryFields.filter((field) => ownValueFields.has(field)).length,
  };
}

/** What the import call needs: new pins for kept values, released pins for taken ones. */
export function buildPublicUpdateDecision(
  rows: readonly PublicCropSyncFieldChange[],
  choices: PublicCropSyncChoices,
): Required<PublicCropUpdateDecision> {
  const choiceOf = (row: PublicCropSyncFieldChange) => resolveChoice(row, choices);
  return {
    unpinFields: rows
      .filter((row) => row.pinned && !isPullBlocked(row) && choiceOf(row) === 'library')
      .map((row) => row.field),
    pinFields: rows.filter((row) => !row.pinned && choiceOf(row) === 'local').map((row) => row.field),
  };
}
