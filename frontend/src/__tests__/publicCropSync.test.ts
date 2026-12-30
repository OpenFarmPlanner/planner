import { describe, expect, it } from 'vitest';
import type { PublicCropSyncFieldChange } from '../api/types';
import {
  buildDefaultSyncChoices,
  buildKeepOwnValuesSelection,
  buildUniformSyncChoices,
  getDefaultSyncChoice,
  getSyncPinBlockedReasonKey,
  getSyncPushBlockedReasonKey,
  splitSyncChoices,
} from '../crops/publicCropSync';
import { isEmptyPublicValue } from '../crop-library/components/publicCropLibrary/formatters';

const change = (over: Partial<PublicCropSyncFieldChange>): PublicCropSyncFieldChange => ({
  field: 'growth_duration_days',
  local_value: 60,
  public_value: 50,
  pushable: true,
  ...over,
});

describe('getDefaultSyncChoice', () => {
  it('takes the library value when only the library has one', () => {
    expect(getDefaultSyncChoice(change({ local_value: null, public_value: 50 }))).toBe('library');
    expect(getDefaultSyncChoice(change({ field: 'notes', local_value: '', public_value: 'Text' }))).toBe('library');
  });

  it('keeps the local value when only the local crop has one', () => {
    expect(getDefaultSyncChoice(change({ local_value: 60, public_value: null }))).toBe('mine');
    expect(getDefaultSyncChoice(change({ field: 'cultivation_types', local_value: ['direct_sowing'], public_value: [] })))
      .toBe('mine');
  });

  it('never preselects sharing a value the variety only inherits from its private crop', () => {
    const inherited = change({ local_value: 60, public_value: null, local_inherited: true });
    expect(getDefaultSyncChoice(inherited)).toBe('library');
    expect(getDefaultSyncChoice(inherited, { allowLocal: true })).toBe('library');
    expect(getDefaultSyncChoice({ ...inherited, local_inherited: false })).toBe('mine');
  });

  it('pins private-only values by default during initial linking', () => {
    const privateNotes = change({ field: 'notes', local_value: 'Private note', public_value: '', pinnable: true });
    expect(getDefaultSyncChoice(privateNotes, { allowLocal: true, keepPrivateValuesLocally: true })).toBe('local');
    expect(getDefaultSyncChoice(privateNotes, { allowLocal: true })).toBe('mine');
    expect(getDefaultSyncChoice(privateNotes, { keepPrivateValuesLocally: true })).toBe('mine');
    expect(getDefaultSyncChoice(change({ local_value: null, public_value: 50, pushable: false }), {
      allowLocal: true, keepPrivateValuesLocally: true,
    })).toBe('library');
  });

  it('prefers the library value when both are set and differ, when linking and when syncing a linked crop', () => {
    expect(getDefaultSyncChoice(change({ local_value: 60, public_value: 50 }))).toBe('library');
    expect(getDefaultSyncChoice(change({ local_value: 60, public_value: 50, pinnable: true }), { allowLocal: true }))
      .toBe('library');
  });

  it('keeps an already pinned field on "Nur lokal"', () => {
    expect(getDefaultSyncChoice(
      change({ local_value: 60, public_value: 50, pinned: true, pinnable: true }),
      { allowLocal: true },
    )).toBe('local');
  });

  it('reads a blank, whitespace-only or language-less local value as empty', () => {
    for (const localValue of ['  \n', {}, '-']) {
      expect(getDefaultSyncChoice(change({ field: 'notes', local_value: localValue, public_value: 'Text' })))
        .toBe('library');
    }
  });

  it('never preselects pushing a field that cannot be pushed', () => {
    expect(getDefaultSyncChoice(change({ field: 'name', local_value: 'Tomate', public_value: '', pushable: false })))
      .toBe('library');
  });
});

describe('sync quick actions and split', () => {
  const changes = [
    change({ field: 'growth_duration_days', local_value: 60, public_value: 50 }),
    change({ field: 'notes', local_value: 'Mein Text', public_value: '' }),
    change({ field: 'name', local_value: 'Tomate', public_value: 'Tomato', pushable: false }),
  ];

  it('preselects every field by the rules', () => {
    expect(buildDefaultSyncChoices(changes)).toEqual({
      growth_duration_days: 'library',
      notes: 'mine',
      name: 'library',
    });
  });

  it('"Alle aus Bibliothek" pulls everything', () => {
    const choices = buildUniformSyncChoices(changes, 'library');
    expect(splitSyncChoices(changes, choices)).toEqual({
      pullFields: ['growth_duration_days', 'notes', 'name'],
      pushFields: [],
      pinFields: [],
    });
  });

  it('"Alle meine Werte" pushes everything that may be pushed', () => {
    const choices = buildUniformSyncChoices(changes, 'mine');
    expect(splitSyncChoices(changes, choices)).toEqual({
      pullFields: ['name'],
      pushFields: ['growth_duration_days', 'notes'],
      pinFields: [],
    });
  });
});

describe('"Nur lokal" (pinned fields)', () => {
  const pinnedChange = change({ field: 'harvest_duration_days', pinned: true, pinnable: true });
  const pinnableChange = change({ field: 'growth_duration_days', pinnable: true });
  const namedChange = change({ field: 'name', pushable: false, pinnable: false });
  const changes = [pinnedChange, pinnableChange, namedChange];

  it('preselects an already pinned field as local only where the flow offers it', () => {
    expect(getDefaultSyncChoice(pinnedChange, { allowLocal: true })).toBe('local');
    expect(getDefaultSyncChoice(pinnableChange, { allowLocal: true })).toBe('library');
    // The link confirmation has no third option.
    expect(getDefaultSyncChoice(pinnedChange)).toBe('library');
  });

  it('"Alle nur lokal" keeps every pinnable field locally and leaves the rest on the library side', () => {
    const choices = buildUniformSyncChoices(changes, 'local');
    expect(choices).toEqual({ harvest_duration_days: 'local', growth_duration_days: 'local', name: 'library' });
    expect(splitSyncChoices(changes, choices, { allowLocal: true })).toEqual({
      pullFields: ['name'],
      pushFields: [],
      pinFields: ['harvest_duration_days', 'growth_duration_days'],
    });
  });

  it('releases a pinned field chosen for the library or for sharing', () => {
    const choices = { harvest_duration_days: 'mine', growth_duration_days: 'library', name: 'library' } as const;
    expect(splitSyncChoices(changes, choices, { allowLocal: true })).toEqual({
      pullFields: ['growth_duration_days', 'name'],
      pushFields: ['harvest_duration_days'],
      pinFields: [],
    });
  });

  it('never pins without the third option, even when a choice says local', () => {
    expect(splitSyncChoices([pinnableChange], { growth_duration_days: 'local' })).toEqual({
      pullFields: ['growth_duration_days'],
      pushFields: [],
      pinFields: [],
    });
  });
});

describe('empty values (backend `is_unset_crop_value`)', () => {
  it('treats nothing, blank text, the unit placeholder and empty lists or objects as empty, never 0 or false', () => {
    [null, undefined, '', '  ', '-', [], {}].forEach((value) => expect(isEmptyPublicValue(value)).toBe(true));
    [0, false, 'Text', ['direct_sowing'], { de: 'Text' }].forEach((value) => expect(isEmptyPublicValue(value)).toBe(false));
  });

  const libraryOnly = change({
    field: 'propagation_duration_days',
    local_value: null,
    public_value: 14,
    pushable: false,
    push_blocked_reason: 'empty',
    pinnable: false,
    pin_blocked_reason: 'empty',
  });

  it('keeps a row without a local value on the library side for every bulk action', () => {
    (['library', 'mine', 'local'] as const).forEach((choice) => {
      const choices = buildUniformSyncChoices([libraryOnly], choice);
      expect(choices).toEqual({ propagation_duration_days: 'library' });
      expect(splitSyncChoices([libraryOnly], choices, { allowLocal: true }).pullFields)
        .toEqual(['propagation_duration_days']);
    });
  });

  it('explains both disabled options with the same tooltip', () => {
    expect(getSyncPushBlockedReasonKey(libraryOnly)).toBe('library.sync.emptyLocalValue');
    expect(getSyncPinBlockedReasonKey(libraryOnly)).toBe('library.sync.emptyLocalValue');
    expect(getSyncPushBlockedReasonKey(change({ field: 'name', pushable: false, push_blocked_reason: 'identity' })))
      .toBe('library.sync.notPushableName');
  });
});

describe('buildKeepOwnValuesSelection (#2707)', () => {
  it('pins own values, fills empty fields and never touches a non-pinnable value', () => {
    expect(buildKeepOwnValuesSelection([
      change({ field: 'growth_duration_days', local_value: 110, public_value: 100, pinnable: true }),
      change({ field: 'notes', local_value: null, public_value: 'Library', pinnable: false }),
      change({ field: 'name', local_value: 'Karotte', public_value: 'Möhre', pinnable: false }),
    ])).toEqual({ pullFields: ['notes'], pushFields: [], pinFields: ['growth_duration_days'] });
  });

  it('never lets one cultivation field take the library while the other keeps its own value', () => {
    expect(buildKeepOwnValuesSelection([
      change({ field: 'cultivation_types', local_value: ['direct_sowing'], public_value: ['pre_cultivation'], pinnable: true }),
      change({ field: 'cultivation_type', local_value: null, public_value: 'pre_cultivation', pinnable: true }),
    ])).toEqual({ pullFields: [], pushFields: [], pinFields: ['cultivation_types'] });
  });

  it('pulls both cultivation fields when the crop has neither', () => {
    expect(buildKeepOwnValuesSelection([
      change({ field: 'cultivation_types', local_value: [], public_value: ['direct_sowing'] }),
      change({ field: 'cultivation_type', local_value: null, public_value: 'direct_sowing' }),
    ]).pullFields).toEqual(['cultivation_types', 'cultivation_type']);
  });

});

describe('a value a moderator did not accept (#3232)', () => {
  it('stays local by default, unless the field cannot be kept locally', () => {
    const notAccepted = change({ not_accepted: true, pinnable: true });
    expect(getDefaultSyncChoice(notAccepted, { allowLocal: true })).toBe('local');
    expect(getDefaultSyncChoice({ ...notAccepted, pinnable: false }, { allowLocal: true })).toBe('library');
    expect(getDefaultSyncChoice(notAccepted)).toBe('library');
  });
});
