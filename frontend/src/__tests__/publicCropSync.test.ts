import { describe, expect, it } from 'vitest';
import type { PublicCropSyncFieldChange } from '../api/types';
import {
  buildDefaultSyncChoices,
  buildKeepOwnValuesSelection,
  buildUniformSyncChoices,
  countReplacedOwnSyncValues,
  getDefaultSyncChoice,
  getDefaultTargetNotesLanguage,
  getSyncPinBlockedReasonKey,
  getSyncPushBlockedReasonKey,
  IMPROVE_FALLBACK_NOTES_WORD_OVERLAP_THRESHOLD,
  preservedNotesWordShare,
  splitSyncChoices,
} from '../crops/publicCropSync';
import { isEmptyPublicValue } from '../crop-library/components/publicCropLibrary/formatters';

const change = (over: Partial<PublicCropSyncFieldChange>): PublicCropSyncFieldChange => ({
  field: 'growth_duration_pre_cultivation_days',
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
    change({ field: 'growth_duration_pre_cultivation_days', local_value: 60, public_value: 50 }),
    change({ field: 'notes', local_value: 'Mein Text', public_value: '' }),
    change({ field: 'name', local_value: 'Tomate', public_value: 'Tomato', pushable: false }),
  ];

  it('preselects every field by the rules', () => {
    expect(buildDefaultSyncChoices(changes)).toEqual({
      growth_duration_pre_cultivation_days: 'library',
      notes: 'mine',
      name: 'library',
    });
  });

  it('"Alle aus Bibliothek" pulls everything', () => {
    const choices = buildUniformSyncChoices(changes, 'library');
    expect(splitSyncChoices(changes, choices)).toEqual({
      pullFields: ['growth_duration_pre_cultivation_days', 'notes', 'name'],
      pushFields: [],
      pinFields: [],
    });
  });

  it('"Alle meine Werte" pushes everything that may be pushed', () => {
    const choices = buildUniformSyncChoices(changes, 'mine');
    expect(splitSyncChoices(changes, choices)).toEqual({
      pullFields: ['name'],
      pushFields: ['growth_duration_pre_cultivation_days', 'notes'],
      pinFields: [],
    });
  });
});

describe('"Nur lokal" (pinned fields)', () => {
  const pinnedChange = change({ field: 'harvest_duration_days', pinned: true, pinnable: true });
  const pinnableChange = change({ field: 'growth_duration_pre_cultivation_days', pinnable: true });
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
    expect(choices).toEqual({ harvest_duration_days: 'local', growth_duration_pre_cultivation_days: 'local', name: 'library' });
    expect(splitSyncChoices(changes, choices, { allowLocal: true })).toEqual({
      pullFields: ['name'],
      pushFields: [],
      pinFields: ['harvest_duration_days', 'growth_duration_pre_cultivation_days'],
    });
  });

  it('releases a pinned field chosen for the library or for sharing', () => {
    const choices = { harvest_duration_days: 'mine', growth_duration_pre_cultivation_days: 'library', name: 'library' } as const;
    expect(splitSyncChoices(changes, choices, { allowLocal: true })).toEqual({
      pullFields: ['growth_duration_pre_cultivation_days', 'name'],
      pushFields: ['harvest_duration_days'],
      pinFields: [],
    });
  });

  it('never pins without the third option, even when a choice says local', () => {
    expect(splitSyncChoices([pinnableChange], { growth_duration_pre_cultivation_days: 'local' })).toEqual({
      pullFields: ['growth_duration_pre_cultivation_days'],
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

describe('pest names that are only the own ones (#3490)', () => {
  // The preview reports such a row without a local value.
  const ownNamesOnly = change({
    field: 'plant_health',
    local_value: null,
    public_value: { entries: [{ name: 'Aphid', catalogue_identity: 'aphid' }] },
    pushable: false,
    push_blocked_reason: 'own_names',
    pinnable: false,
    pin_blocked_reason: 'own_names',
  });

  it('never preselects sharing, also when contributing', () => {
    const options = { allowLocal: true, preferOwnValues: true };
    expect(getDefaultSyncChoice(ownNamesOnly, options)).toBe('library');
    expect(splitSyncChoices([ownNamesOnly], buildUniformSyncChoices([ownNamesOnly], 'mine'), options))
      .toEqual({ pullFields: ['plant_health'], pushFields: [], pinFields: [] });
    expect(countReplacedOwnSyncValues([ownNamesOnly], ['plant_health'])).toBe(0);
  });

  it('says that own names are not shared, and only that a crop without entries has no value', () => {
    expect(getSyncPushBlockedReasonKey(ownNamesOnly)).toBe('plantHealth.officialHelper');
    expect(getSyncPinBlockedReasonKey(ownNamesOnly)).toBe('plantHealth.officialHelper');
    const unset = { ...ownNamesOnly, push_blocked_reason: 'empty', pin_blocked_reason: 'empty' } as const;
    expect(getSyncPushBlockedReasonKey(unset)).toBe('library.sync.emptyLocalValue');
    expect(getSyncPinBlockedReasonKey(unset)).toBe('library.sync.emptyLocalValue');
  });
});

describe('buildKeepOwnValuesSelection (#2707)', () => {
  it('pins own values, fills empty fields and never touches a non-pinnable value', () => {
    expect(buildKeepOwnValuesSelection([
      change({ field: 'growth_duration_pre_cultivation_days', local_value: 110, public_value: 100, pinnable: true }),
      change({ field: 'notes', local_value: null, public_value: 'Library', pinnable: false }),
      change({ field: 'name', local_value: 'Karotte', public_value: 'Möhre', pinnable: false }),
    ])).toEqual({ pullFields: ['notes'], pushFields: [], pinFields: ['growth_duration_pre_cultivation_days'] });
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
    expect(getDefaultSyncChoice(notAccepted, { allowLocal: true, preferOwnValues: true })).toBe('local');
    expect(getDefaultSyncChoice({ ...notAccepted, pinnable: false }, { allowLocal: true, preferOwnValues: true })).toBe('library');
  });
});

describe('contributing on an already-linked crop (`preferOwnValues`, #3365)', () => {
  const opts = { allowLocal: true, preferOwnValues: true } as const;

  it('preselects "Meine Kultur" when both sides differ and the field can be shared', () => {
    expect(getDefaultSyncChoice(change({ local_value: 95, public_value: 90, pushable: true, pinnable: true }), opts))
      .toBe('mine');
    expect(getDefaultSyncChoice(change({ field: 'notes', local_value: 'Eigene Notiz', public_value: 'Text', pushable: true, pinnable: true }), opts))
      .toBe('mine');
    expect(getDefaultSyncChoice(
      change({ field: 'companions', local_value: [{ family: 'Alliaceae' }], public_value: [{ family: 'Brassicaceae' }], pushable: true, pinnable: true }),
      opts,
    )).toBe('mine');
  });

  it('preselects "Nur lokal" when a differing own value cannot be shared but can be pinned, else falls back to library', () => {
    expect(getDefaultSyncChoice(change({ local_value: 95, public_value: 90, pushable: false, pinnable: true }), opts))
      .toBe('local');
    expect(getDefaultSyncChoice(change({ field: 'notes', local_value: 'Eigene Notiz', public_value: 'Text', pushable: false, pinnable: true }), opts))
      .toBe('local');
    expect(getDefaultSyncChoice(change({ field: 'name', local_value: 'Tomate', public_value: 'Tomato', pushable: false, pinnable: false }), opts))
      .toBe('library');
    expect(getDefaultSyncChoice(change({ field: 'nutrient_demand', local_value: 'high', public_value: 'low', pushable: false, pinnable: false, pin_blocked_reason: 'species_invariant' }), opts))
      .toBe('library');
    // Without allowLocal, non-pushable fields fall back to library.
    expect(getDefaultSyncChoice(change({ local_value: 95, public_value: 90, pushable: false, pinnable: true }), { preferOwnValues: true }))
      .toBe('library');
  });

  it('keeps an empty project value on the library side', () => {
    expect(getDefaultSyncChoice(
      change({ local_value: null, public_value: 90, pushable: false, push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty' }),
      opts,
    )).toBe('library');
    expect(getDefaultSyncChoice(
      change({ field: 'notes', local_value: '', public_value: 'Text', pushable: false, push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty' }),
      opts,
    )).toBe('library');
    expect(getDefaultSyncChoice(
      change({ field: 'companions', local_value: [], public_value: [{ family: 'Brassicaceae' }], pushable: false, push_blocked_reason: 'empty', pinnable: false, pin_blocked_reason: 'empty' }),
      opts,
    )).toBe('library');
  });

  it('keeps pinned values on "Nur lokal" and inherited values on the library side', () => {
    expect(getDefaultSyncChoice(change({ local_value: 95, public_value: 90, pushable: true, pinned: true, pinnable: true }), opts))
      .toBe('local');
    expect(getDefaultSyncChoice(change({ local_value: 95, public_value: 90, pushable: true, pinnable: true, local_inherited: true }), opts))
      .toBe('library');
    expect(getDefaultSyncChoice(change({ local_value: 95, public_value: null, pushable: true, pinnable: true, local_inherited: true }), opts))
      .toBe('library');
  });

  it('counts only non-empty, non-inherited pulled fields as replaced own values', () => {
    const changes: PublicCropSyncFieldChange[] = [
      change({ field: 'growth_duration_pre_cultivation_days', local_value: 95, public_value: 90 }),
      change({ field: 'harvest_duration_days', local_value: 20, public_value: 25, pinned: true, pinnable: true }),
      change({ field: 'propagation_duration_days', local_value: null, public_value: 14, pushable: false, push_blocked_reason: 'empty' }),
      change({ field: 'row_spacing_m', local_value: 0.4, public_value: 0.3, local_inherited: true }),
      change({ field: 'notes', local_value: '', public_value: 'Text', pushable: false, push_blocked_reason: 'empty' }),
    ];
    expect(countReplacedOwnSyncValues(changes, [])).toBe(0);
    expect(countReplacedOwnSyncValues(changes, ['propagation_duration_days', 'row_spacing_m', 'notes'])).toBe(0);
    expect(countReplacedOwnSyncValues(changes, ['growth_duration_pre_cultivation_days', 'propagation_duration_days'])).toBe(1);
    expect(countReplacedOwnSyncValues(changes, ['growth_duration_pre_cultivation_days', 'harvest_duration_days', 'row_spacing_m'])).toBe(2);
  });
});

describe('fallback notes target language preselection (#3393)', () => {
  it('preselects improving the loaded language when only a few words changed', () => {
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Prefers sunny locations and well-drained soil. Water regularly during dry spells.',
      editedText: 'Prefers sunny spots and well-drained soil. Water regularly during hot, dry spells.',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('en');
  });

  it('preselects adding the UI language when fallback notes were replaced with a translation', () => {
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Prefers sunny locations and well-drained soil. Water regularly during dry spells.',
      editedText: 'Bevorzugt sonnige Standorte und durchlässigen Boden. Bei Trockenheit regelmäßig gießen.',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');
  });

  it('preselects improving when a sentence is added to the existing fallback note', () => {
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Prefers sunny locations and well-drained soil.',
      editedText: 'Prefers sunny locations and well-drained soil. Mulch in summer to keep moisture.',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('en');
  });

  it('handles empty, non-string, and punctuation-only inputs safely by defaulting to UI language', () => {
    for (const [loadedText, editedText] of [
      ['', 'Eigene Notiz'],
      ['   \n\t  ', 'Eigene Notiz'],
      [null, 'Eigene Notiz'],
      [undefined, 'Eigene Notiz'],
      ['English fallback', ''],
      ['English fallback', '   '],
      ['--- ... !!!', '--- ... ???'],
    ] as const) {
      expect(preservedNotesWordShare(loadedText, editedText)).toBe(0);
      expect(getDefaultTargetNotesLanguage({
        loadedText,
        editedText,
        loadedLanguageCode: 'en',
        uiLanguageCode: 'de',
      })).toBe('de');
    }
  });

  it('ignores casing, Markdown syntax, and punctuation differences', () => {
    expect(preservedNotesWordShare(
      'Sow **thinly** in rows, 20 cm apart.',
      'sow thinly in rows (20 cm apart)!',
    )).toBe(1);
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Keep Soil Moist.',
      editedText: 'keep soil moist!',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('en');
  });

  it('handles Unicode letters, diacritics, and NFC/NFD normalization', () => {
    // NFD decomposed accents vs NFC precomposed accents in French.
    expect(preservedNotesWordShare(
      'Arrosage re\u0301gulier en e\u0301te\u0301.',
      'Arrosage régulier en été et au printemps.',
    )).toBe(1);
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Kräftiger Boden, regelmäßig gießen.',
      editedText: 'Kräftiger, humoser Boden, regelmäßig gießen.',
      loadedLanguageCode: 'de',
      uiLanguageCode: 'en',
    })).toBe('de');
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Så ytligt i väldränerad jord.',
      editedText: 'Så ytligt i väldränerad, fuktig jord.',
      loadedLanguageCode: 'sv',
      uiLanguageCode: 'de',
    })).toBe('sv');
  });

  it('keeps UI language preselected for translations that share numbers, units, cognates, or URLs', () => {
    // Pure numbers are excluded when letter words exist, so measurements do not falsely trigger "improve".
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Sow 2 cm deep at 20 °C.',
      editedText: '2 cm tief bei 20 °C säen.',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Direct sow in April, 2 cm deep at 20 °C. Good for compost and mulch.',
      editedText: 'Direktsaat im April, 2 cm tief bei 20 °C. Gut für Kompost und Mulch.',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'See [planting guide](https://example.org/grow/vegetables/tomato/planting-guide) for details.',
      editedText: 'Siehe [Pflanzanleitung](https://example.org/grow/vegetables/tomato/planting-guide) für Details.',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');
  });

  it('preselects improving when numbers are adjusted inside a fallback note or in numeric-only notes', () => {
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Sow 2 cm deep at 20 °C.',
      editedText: 'Sow 3 cm deep at 22 °C.',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('en');
    // Pure numeric note falls back to numeric tokens.
    expect(getDefaultTargetNotesLanguage({
      loadedText: '15-20',
      editedText: '15-25',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('en');
    expect(getDefaultTargetNotesLanguage({
      loadedText: '15-20',
      editedText: '30-40',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');
  });

  it('handles short 1–3 word notes and typo fixes predictably', () => {
    // 1-word note: keeping the word and adding detail improves; replacing the sole word adds.
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Perennial',
      editedText: 'Perennial herb',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('en');
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Perennial',
      editedText: 'Mehrjährig',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Tomato',
      editedText: 'Tomate',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');

    // 2-word note: fixing a typo in one word keeps 1/2 (threshold 0.5) -> improve; translating both -> add.
    expect(preservedNotesWordShare('Water reglarly', 'Water regularly')).toBe(IMPROVE_FALLBACK_NOTES_WORD_OVERLAP_THRESHOLD);
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Water reglarly',
      editedText: 'Water regularly',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('en');
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Water regularly',
      editedText: 'Regelmäßig gießen',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');

    // 3-word note: fixing a typo keeps 2/3 -> improve; translating keeps 0/3 -> add.
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Keep soil moits',
      editedText: 'Keep soil moist',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('en');
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Keep soil moist',
      editedText: 'Boden feucht halten',
      loadedLanguageCode: 'en',
      uiLanguageCode: 'de',
    })).toBe('de');
  });

  it('respects word multiplicity when counting preserved words', () => {
    expect(preservedNotesWordShare(
      'in the morning, in the afternoon, in the evening',
      'Morgens, mittags und abends in der Sonne',
    )).toBeCloseTo(1 / 9);
  });

  it('returns the existing or UI language unchanged when loadedLanguageCode is empty or matches UI language', () => {
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'English text',
      editedText: 'English text edited',
      loadedLanguageCode: '',
      uiLanguageCode: 'de',
    })).toBe('de');
    expect(getDefaultTargetNotesLanguage({
      loadedText: 'Deutscher Text',
      editedText: 'Komplett neuer Text',
      loadedLanguageCode: 'de',
      uiLanguageCode: 'de',
    })).toBe('de');
  });
});
