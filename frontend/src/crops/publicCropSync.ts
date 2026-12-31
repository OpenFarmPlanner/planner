import type {
  PublicCropSyncFieldChange,
  PublicCropSyncPinBlockedReason,
  PublicCropSyncPullBlockedReason,
} from '../api/types';
import { isEmptyPublicValue } from '../crop-library/components/publicCropLibrary/formatters';

/**
 * Which side wins for one differing field when a crop is synced with its
 * public entry: `library` overwrites the local value, `mine` writes the local
 * value into the entry, `local` keeps the local value without sharing it — the
 * field is pinned (`Crop.library_pinned_fields`) and drops out of every later
 * library diff, so it never leaves a pull or push action standing. `local` is
 * is available during initial linking and later library synchronization.
 */
export type PublicCropSyncChoice = 'library' | 'mine' | 'local';

export interface PublicCropSyncChoiceOptions {
  /** Offer "Nur lokal" to pin values during linking or synchronization. */
  allowLocal?: boolean;
  /** Initial linking keeps private-only values pinned instead of leaving an open contribution. */
  keepPrivateValuesLocally?: boolean;
  /**
   * Contributing on an already-linked crop ("Zur Bibliothek beitragen"):
   * differing own values default to sharing ("Meine Kultur") when pushable,
   * or staying local ("Nur lokal") when pinnable.
   */
  preferOwnValues?: boolean;
}

/** Whether the project crop carries a value of its own on this diff row. */
export function hasSyncLocalValue(change: PublicCropSyncFieldChange): boolean {
  return change.push_blocked_reason !== 'empty' && !isEmptyPublicValue(change.local_value);
}

/**
 * How many fields pulled from the library replace a value the crop already
 * carries itself (excluding empty fields and values a variety only inherits
 * from its private general crop).
 */
export function countReplacedOwnSyncValues(
  changes: readonly PublicCropSyncFieldChange[],
  pullFields: readonly string[],
): number {
  const byField = new Map(changes.map((change) => [change.field, change]));
  return pullFields.filter((field) => {
    const change = byField.get(field);
    return Boolean(change && !change.local_inherited && hasSyncLocalValue(change));
  }).length;
}

/**
 * Whether "Nur lokal" can be chosen for this field. The rule lives in the
 * backend alone (`library_pin_blocked_reason`); the preview reports it per field.
 */
export function canKeepSyncFieldLocally(change: PublicCropSyncFieldChange): boolean {
  return change.pinnable === true;
}

/** Whether the library value is skipped on pull (e.g. out of range). */
export function isPullBlocked(change: Pick<PublicCropSyncFieldChange, 'pull_blocked_reason'>): boolean {
  return Boolean(change.pull_blocked_reason);
}

/** Whether taking the library side of a bulk update group would write nothing. */
export function isGroupPullBlocked(
  group: { changes: ReadonlyArray<Pick<PublicCropSyncFieldChange, 'pull_blocked_reason'>> },
): boolean {
  return group.changes.length > 0 && group.changes.every(isPullBlocked);
}

/** One tooltip for both disabled options of a row without a local value. */
const EMPTY_LOCAL_VALUE_KEY = 'library.sync.emptyLocalValue';

/** A crop with only own pest names has entries, so "no value here" would be wrong (#3490). */
function emptyLocalValueKey(field: string): string {
  return field === 'plant_health' ? 'plantHealth.officialHelper' : EMPTY_LOCAL_VALUE_KEY;
}

const PIN_BLOCKED_REASON_KEYS: Record<Exclude<PublicCropSyncPinBlockedReason, 'empty'>, string> = {
  identity: 'library.sync.notPinnableIdentity',
  species_invariant: 'library.sync.notPinnableSpeciesInvariant',
};

const PULL_BLOCKED_REASON_KEYS: Record<PublicCropSyncPullBlockedReason, string> = {
  library_value_out_of_range: 'library.sync.notPullableOutOfRange',
};

/**
 * The i18n key explaining why "Meine Kultur" is unavailable. A row the backend
 * flags `empty`, or one whose local value is empty when no reason came along
 * (the add-crop link conflicts are built in the frontend), shares the "Nur
 * lokal" tooltip.
 */
export function getSyncPushBlockedReasonKey(change: PublicCropSyncFieldChange): string | null {
  if (change.pushable) return null;
  if (change.push_blocked_reason === 'empty' || isEmptyPublicValue(change.local_value)) {
    return emptyLocalValueKey(change.field);
  }
  return change.field === 'name' ? 'library.sync.notPushableName' : 'library.sync.notPushable';
}

/** The i18n key for one of the backend's reasons why a field cannot be kept locally. */
export function getPinBlockedReasonKey(field: string, reason: PublicCropSyncPinBlockedReason): string | null {
  return reason === 'empty' ? emptyLocalValueKey(field) : PIN_BLOCKED_REASON_KEYS[reason] ?? null;
}

/** The i18n key explaining why "Nur lokal" is unavailable, or null when the backend named no reason. */
export function getSyncPinBlockedReasonKey(change: PublicCropSyncFieldChange): string | null {
  if (canKeepSyncFieldLocally(change) || !change.pin_blocked_reason) return null;
  return getPinBlockedReasonKey(change.field, change.pin_blocked_reason);
}

/** The i18n key explaining why taking the library value is unavailable, or null when pullable. */
export function getSyncPullBlockedReasonKey(
  change: Pick<PublicCropSyncFieldChange, 'pull_blocked_reason'>,
): string | null {
  if (!change.pull_blocked_reason) return null;
  return PULL_BLOCKED_REASON_KEYS[change.pull_blocked_reason] ?? null;
}

export type PublicCropSyncChoices = Record<string, PublicCropSyncChoice>;

/**
 * The preselection for one field:
 * - Already pinned or declined by a moderator -> "Nur lokal" where pinnable.
 * - Empty local value, or a value a variety only inherits from its private
 *   general crop -> library.
 * - First-time linking / importing (`preferOwnValues: false`): only the local
 *   crop has a value -> "Meine Kultur" (or "Nur lokal" when
 *   `keepPrivateValuesLocally`); both set and different -> library.
 * - Contributing on an already-linked crop (`preferOwnValues: true`, #3365):
 *   both set and different -> "Meine Kultur" when pushable, else "Nur lokal"
 *   where pinnable, else library.
 */
export function getDefaultSyncChoice(
  change: PublicCropSyncFieldChange,
  { allowLocal = false, keepPrivateValuesLocally = false, preferOwnValues = false }: PublicCropSyncChoiceOptions = {},
): PublicCropSyncChoice {
  // A value a moderator did not accept is never preselected for re-proposing:
  // keep it locally where possible, otherwise fall back to the library side.
  if (change.not_accepted) {
    return allowLocal && canKeepSyncFieldLocally(change) ? 'local' : 'library';
  }
  // A field the user already pinned stays pinned unless they release it here.
  if (allowLocal && change.pinned && canKeepSyncFieldLocally(change)) return 'local';
  if (!hasSyncLocalValue(change)) return 'library';
  // A value the variety only inherits from the private general crop is a
  // project default, not variety data: sharing it is an explicit choice.
  if (change.local_inherited) return 'library';
  if (!change.pushable) {
    return preferOwnValues && allowLocal && canKeepSyncFieldLocally(change) ? 'local' : 'library';
  }
  const hasPublicValue = !isEmptyPublicValue(change.public_value);
  if (!hasPublicValue) {
    return allowLocal && keepPrivateValuesLocally && canKeepSyncFieldLocally(change) ? 'local' : 'mine';
  }
  return preferOwnValues ? 'mine' : 'library';
}

export function buildDefaultSyncChoices(
  changes: readonly PublicCropSyncFieldChange[],
  options: PublicCropSyncChoiceOptions = {},
): PublicCropSyncChoices {
  return Object.fromEntries(changes.map((change) => [change.field, getDefaultSyncChoice(change, options)]));
}

export function buildSafeImportSyncChoices(
  changes: readonly PublicCropSyncFieldChange[], mode: 'copy' | 'link',
): PublicCropSyncChoices {
  const choices: PublicCropSyncChoices = {};
  for (const change of changes) {
    if (!change.pinned && isEmptyPublicValue(change.local_value)) choices[change.field] = 'library';
    else if (mode === 'copy') choices[change.field] = 'mine';
    else if (canKeepSyncFieldLocally(change)) choices[change.field] = 'local';
  }
  return choices;
}

const CULTIVATION_TYPE_FIELDS: readonly string[] = ['cultivation_types', 'cultivation_type'];

/**
 * The decision for linking a project crop to its general library entry while
 * publishing a Sorte: no comparison, the crop's own values win. An empty field
 * takes the library value, a field with a value is pinned where it can be.
 * A field that cannot be pinned (the crop name, ...) is left out of both lists,
 * so the backend keeps its project value untouched.
 * `cultivation_type` and `cultivation_types` stay a pair: when one keeps its
 * own value the other never takes the library's, or the crop would contradict
 * itself.
 */
export function buildKeepOwnValuesSelection(
  changes: readonly PublicCropSyncFieldChange[],
): PublicCropSyncSelection {
  const keepsOwnValue = (change: PublicCropSyncFieldChange) => !isEmptyPublicValue(change.local_value);
  const keepCultivation = changes.some((change) => (
    CULTIVATION_TYPE_FIELDS.includes(change.field) && keepsOwnValue(change)
  ));
  const pullFields: string[] = [];
  const pinFields: string[] = [];
  for (const change of changes) {
    const keep = keepsOwnValue(change);
    if (!keep && !(keepCultivation && CULTIVATION_TYPE_FIELDS.includes(change.field))) {
      pullFields.push(change.field);
    } else if (keep && canKeepSyncFieldLocally(change)) {
      pinFields.push(change.field);
    }
  }
  return { pullFields, pushFields: [], pinFields };
}

function isChoiceAvailable(change: PublicCropSyncFieldChange, choice: PublicCropSyncChoice): boolean {
  if (choice === 'mine') return change.pushable;
  if (choice === 'local') return canKeepSyncFieldLocally(change);
  return true;
}

/**
 * "Alle aus Bibliothek" / "Alle teilen" / "Alle nur lokal" — a field that
 * cannot take the chosen side (not pushable, nothing to keep) stays on the
 * library side.
 */
export function buildUniformSyncChoices(
  changes: readonly PublicCropSyncFieldChange[],
  choice: PublicCropSyncChoice,
): PublicCropSyncChoices {
  return Object.fromEntries(changes.map((change) => [
    change.field,
    isChoiceAvailable(change, choice) ? choice : 'library',
  ]));
}

export interface PublicCropSyncSelection {
  /** Take the library's value locally. */
  pullFields: string[];
  /** Write the local value into the library entry. */
  pushFields: string[];
  /** Keep the local value, not shared (pinned). */
  pinFields: string[];
}

export function splitSyncChoices(
  changes: readonly PublicCropSyncFieldChange[],
  choices: PublicCropSyncChoices,
  options: PublicCropSyncChoiceOptions = {},
): PublicCropSyncSelection {
  const pullFields: string[] = [];
  const pushFields: string[] = [];
  const pinFields: string[] = [];
  changes.forEach((change) => {
    const choice = choices[change.field] ?? getDefaultSyncChoice(change, options);
    if (choice === 'local' && options.allowLocal && canKeepSyncFieldLocally(change)) {
      pinFields.push(change.field);
    } else if (choice === 'mine' && change.pushable) {
      pushFields.push(change.field);
    } else if (!isPullBlocked(change)) {
      pullFields.push(change.field);
    }
  });
  return { pullFields, pushFields, pinFields };
}

export type PublicCropSyncSubmitResult =
  | { success: true }
  | { success: false; error: string; code?: string };

/**
 * Minimum share of words from the loaded fallback note that must still appear
 * in the edited note to preselect improving the existing language version
 * instead of adding a new version in the UI language (#3393).
 */
export const IMPROVE_FALLBACK_NOTES_WORD_OVERLAP_THRESHOLD = 0.5;

const URL_PATTERN = /https?:\/\/[^\s)<>]+/gi;
const WORD_TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
const HAS_LETTER_PATTERN = /\p{L}/u;

function extractComparableWords(text: string): string[] {
  const normalized = text.normalize('NFC').replace(URL_PATTERN, ' ').toLowerCase();
  const tokens = normalized.match(WORD_TOKEN_PATTERN) ?? [];
  const letterTokens = tokens.filter((token) => HAS_LETTER_PATTERN.test(token));
  return letterTokens.length > 0 ? letterTokens : tokens;
}

/**
 * Share (0..1) of words from `loadedText` that still appear in `editedText`,
 * respecting word multiplicity. Returns 0 when either text has no comparable
 * words.
 */
export function preservedNotesWordShare(loadedText: unknown, editedText: unknown): number {
  if (typeof loadedText !== 'string' || typeof editedText !== 'string') return 0;
  const loadedWords = extractComparableWords(loadedText);
  if (loadedWords.length === 0) return 0;
  const editedWords = extractComparableWords(editedText);
  if (editedWords.length === 0) return 0;

  const remaining = new Map<string, number>();
  for (const word of editedWords) {
    remaining.set(word, (remaining.get(word) ?? 0) + 1);
  }

  let matched = 0;
  for (const word of loadedWords) {
    const count = remaining.get(word) ?? 0;
    if (count > 0) {
      matched += 1;
      remaining.set(word, count - 1);
    }
  }
  return matched / loadedWords.length;
}

/**
 * Preselected target language when sharing edited fallback notes (#3393):
 * preselect improving the loaded language version when at least half of the
 * loaded note's words are still present; otherwise add as a UI-language
 * version.
 */
export function getDefaultTargetNotesLanguage({
  loadedText,
  editedText,
  loadedLanguageCode,
  uiLanguageCode,
}: {
  loadedText: unknown;
  editedText: unknown;
  loadedLanguageCode: string;
  uiLanguageCode: string;
}): string {
  if (!loadedLanguageCode || loadedLanguageCode === uiLanguageCode) {
    return loadedLanguageCode || uiLanguageCode;
  }
  return preservedNotesWordShare(loadedText, editedText) >= IMPROVE_FALLBACK_NOTES_WORD_OVERLAP_THRESHOLD
    ? loadedLanguageCode
    : uiLanguageCode;
}
