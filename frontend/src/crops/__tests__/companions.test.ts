import { describe, expect, it } from 'vitest';

import type { Crop, CropCompanion, PublicCrop, PublicCropCompanion } from '../../api/types';
import {
  buildCompanionFormOptions,
  buildCompanionItemsByCrop,
  buildLibraryCompanionRows,
  findCompanionOptionByName,
  findKulturId,
  isCompanionInformationText,
  formatCompanionCell,
  parseCompanionCell,
  relationPartner,
} from '../companions';

describe('findCompanionOptionByName', () => {
  it('prefers a species group over a crop listed before it', () => {
    const options = buildCompanionFormOptions(
      [
        { target: { type: 'crop', cropId: 1, label: 'Tomate' }, familyKey: 'Apiaceae' },
        { target: { type: 'species', speciesId: 90, label: 'Tomate', isSpeciesGroup: true }, familyKey: 'Solanaceae' },
      ],
      [], (key) => key, 'none',
    );

    expect(options.map((option) => option.type)).toEqual(['crop', 'species']);
    expect(findCompanionOptionByName('tomate', options, (name) => `${name} (all)`)).toMatchObject({ speciesId: 90 });
  });
});

describe('informational companion text', () => {
  it.each([
    'No specific bad neighbors known — all-rounder',
    'No known bad neighbours.',
    'Keine spezifischen schlechten Nachbarn bekannt — Allrounder',
    'Aucun mauvais voisin connu — polyvalent',
    'No se conocen malos vecinos — versátil',
  ])('recognizes absence prose without rewriting it: %s', (text) => {
    expect(isCompanionInformationText(text)).toBe(true);
  });

  it.each(['Dill', 'Noir de Crimée', 'Basilikum; schützt vor Schädlingen', 'Neighbours with shared pests'])('retains genuine/unrecognized free-text neighbours: %s', (text) => {
    expect(isCompanionInformationText(text)).toBe(false);
  });
});

const crop = (id: number, name: string, variety = '', extra: Partial<Crop> = {}): Crop => (
  { id, name, variety, ...extra } as Crop
);

const relation = (overrides: Partial<CropCompanion>): CropCompanion => ({
  crop: 1,
  companion_crop: null,
  companion_family: null,
  companion_text: '',
  kind: 'bad',
  reason: 'other',
  note: '',
  ...overrides,
});

describe('parseCompanionCell', () => {
  const names = (...list: string[]) => list.map((name) => ({ name, reason: 'other', note: '' }));

  it('reads names separated by commas, semicolons and line breaks', () => {
    expect(parseCompanionCell('Tomate; Basilikum, Kreuzblütler'))
      .toEqual(names('Tomate', 'Basilikum', 'Kreuzblütler'));
    expect(parseCompanionCell('Tomate\nBasilikum;\r\nDill')).toEqual(names('Tomate', 'Basilikum', 'Dill'));
  });

  it('does not split inside parentheses', () => {
    expect(parseCompanionCell('Kräuter (Dill; Basilikum), Kohl (alle)'))
      .toEqual(names('Kräuter (Dill; Basilikum)', 'Kohl (alle)'));
  });

  it('keeps hyphenated names whole', () => {
    expect(parseCompanionCell('Pak-Choi; Zucker-Mais')).toEqual(names('Pak-Choi', 'Zucker-Mais'));
  });

  it('ignores empty lines, stray separators and non-text cells', () => {
    expect(parseCompanionCell('\n Salbei ;\n\n;,')).toEqual(names('Salbei'));
    expect(parseCompanionCell(42)).toEqual([]);
  });

  it.each(['#', '-', '?', '...', '—', '_', '/', '(?)', '※', '✓', '# ? – /'])(
    'ignores the placeholder %s', (placeholder) => {
      expect(parseCompanionCell(` ${placeholder} `)).toEqual([]);
      expect(parseCompanionCell(`Dill; ${placeholder}`)).toEqual(names('Dill'));
    },
  );

  it('gives each note to exactly one neighbor, several entries per line', () => {
    expect(parseCompanionCell('Tomate | A; Gurke | B, mit Komma; Basilikum')).toEqual([
      { name: 'Tomate', reason: 'other', note: 'A' },
      { name: 'Gurke', reason: 'other', note: 'B, mit Komma' },
      ...names('Basilikum'),
    ]);
    expect(parseCompanionCell('Tomate; Gurke | Kommentar')).toEqual([...names('Tomate'), { name: 'Gurke', reason: 'other', note: 'Kommentar' }]);
    expect(parseCompanionCell('Tomate, Gurke | Kommentar')).toEqual([...names('Tomate'), { name: 'Gurke', reason: 'other', note: 'Kommentar' }]);
    expect(parseCompanionCell('Tomate | (siehe Quelle; Dill')).toEqual([{ name: 'Tomate', reason: 'other', note: '(siehe Quelle' }, ...names('Dill')]);
    expect(parseCompanionCell('Tomate | "A; B | C"; Dill')).toEqual([{ name: 'Tomate', reason: 'other', note: 'A; B | C' }, ...names('Dill')]);
  });

  it('defers spaced-dash groups for exact backend name resolution', () => {
    expect(parseCompanionCell('Salat - Pflücksalat; Tomate – Roma')).toEqual([{ name: 'Salat - Pflücksalat; Tomate – Roma', reason: 'other', note: '', legacy: true }]);
  });

  it('writes neighbors separated by "; " and reads neighbors and notes back in order', () => {
    const items = [
      { name: 'Basilikum', reason: 'pest_control', note: '' },
      { name: 'Tagetes', reason: 'other', note: 'lockt Schnecken ab, laut Quelle - S. 3' },
      { name: 'Kräuter (Dill, Basilikum)', reason: 'other', note: '' },
      { name: 'Ringelblume', reason: 'other', note: 'lockt Schnecken ab, laut Quelle - S. 3' },
    ] as const;

    expect(formatCompanionCell(items)).toBe([
      'Basilikum',
      'Tagetes | lockt Schnecken ab, laut Quelle - S. 3',
      '"Kräuter (Dill, Basilikum)"',
      'Ringelblume | lockt Schnecken ab, laut Quelle - S. 3',
    ].join('; '));
    expect(parseCompanionCell(formatCompanionCell(items))).toEqual(items.map((item) => ({ ...item, reason: 'other' })));
    expect(formatCompanionCell([])).toBeNull();
  });
});

describe('findKulturId', () => {
  const kultur = crop(1, 'Tomate');
  const linkedVariety = crop(2, 'Tomate', 'Roma', { general_crop: 1 });
  const unlinkedVariety = crop(3, ' tomate ', 'Ochsenherz');
  const orphanVariety = crop(4, 'Paprika', 'Frühzauber');

  it('resolves a variety to its Kultur by species link, else by name', () => {
    const crops = [kultur, linkedVariety, unlinkedVariety, orphanVariety];

    expect(findKulturId(kultur, crops)).toBe(1);
    expect(findKulturId(linkedVariety, crops)).toBe(1);
    expect(findKulturId(unlinkedVariety, crops)).toBe(1);
    expect(findKulturId(orphanVariety, crops)).toBeNull();
  });
});

describe('export items', () => {
  it('lists a shared pair on both Kulturen and names families and free text', () => {
    const crops = [crop(1, 'Tomate', '', { crop_display_name: 'Tomato' }),
      crop(2, 'Kartoffel', '', { crop_display_name: 'Potato' }), crop(3, 'Tomate', 'Roma')];
    const relations = [
      relation({ crop: 1, companion_crop: 2, reason: 'shared_pests_diseases' }),
      relation({ crop: 1, companion_family: 'Brassicaceae', kind: 'good' }),
      relation({ crop: 2, companion_text: 'Salbei', note: 'hemmt' }),
    ];

    const items = buildCompanionItemsByCrop(crops, relations, (key) => `family:${key}`);

    expect(items.get(1)).toEqual({
      good: [{ name: 'family:Brassicaceae', reason: 'other', note: '' }],
      bad: [{ name: 'Kartoffel', reason: 'shared_pests_diseases', note: '' }],
    });
    expect(items.get(2)?.bad.map((item) => item.name)).toEqual(['Tomate', 'Salbei']);
    expect(items.has(3)).toBe(false);
  });

  it('names the other crop of a pair from either side', () => {
    const pair = relation({ crop: 1, companion_crop: 2 });

    expect(relationPartner(pair, 1)).toEqual({ type: 'crop', cropId: 2 });
    expect(relationPartner(pair, 2)).toEqual({ type: 'crop', cropId: 1 });
  });
});

describe('buildLibraryCompanionRows', () => {
  const item = (overrides: Partial<PublicCropCompanion>): PublicCropCompanion => ({
    species: null, species_name: '', family: null, kind: 'bad', reason: 'other', note: '', ...overrides,
  });
  const entry = (id: number, name: string, species: number, companions: PublicCropCompanion[] = [], extra: Partial<PublicCrop> = {}) => (
    { id, name, display_name: name, variety: '', crop_species: species, status: 'published', companions, ...extra } as PublicCrop
  );
  const familyLabel = (key: string) => `${key} (Pflanzenfamilie)`;

  it("links a species neighbour to its entry and shows the other side of a pair", () => {
    const tomato = entry(1, 'Tomate', 10, [
      item({ species: 20, species_name: 'Kartoffel' }),
      item({ species: 30, species_name: 'Fenchel', kind: 'good' }),
      item({ family: 'Brassicaceae', kind: 'good' }),
    ]);
    const potato = entry(2, 'Kartoffel', 20);
    const basil = entry(3, 'Basilikum', 40, [item({ species: 10, kind: 'good', reason: 'pest_control' })]);
    const romaVariety = entry(4, 'Tomate', 10, [], { variety: 'Roma' });

    const rows = buildLibraryCompanionRows(tomato, [tomato, potato, basil, romaVariety], familyLabel);

    expect(rows.map((row) => [row.label, row.kind, row.entry?.id ?? null])).toEqual([
      ['Kartoffel', 'bad', 2],
      ['Fenchel', 'good', null],
      ['Brassicaceae (Pflanzenfamilie)', 'good', null],
      ['Basilikum', 'good', 3],
    ]);
    expect(rows[3].reason).toBe('pest_control');
  });

  it("does not mirror a pair the entry already lists, nor a removed entry's neighbours", () => {
    const tomato = entry(1, 'Tomate', 10, [item({ species: 20, species_name: 'Kartoffel', kind: 'bad' })]);
    const potato = entry(2, 'Kartoffel', 20, [item({ species: 10, kind: 'good' })]);
    const removed = entry(3, 'Basilikum', 40, [item({ species: 10 })], { status: 'removed' });

    const rows = buildLibraryCompanionRows(tomato, [tomato, potato, removed], familyLabel);

    expect(rows.map((row) => [row.label, row.kind])).toEqual([['Kartoffel', 'bad']]);
  });

  it('formats flagged species-group companions with the speciesGroupLabel formatter and mirrors onto member entries with direct precedence', () => {
    const fleischtomate = entry(11, 'Fleischtomate', 80, [], {
      crop_species_group: {
        id: 79, name: 'Tomate', display_name: 'Tomate', scientific_name: 'Solanum lycopersicum', member_count: 5,
      },
    });
    const sossentomate = entry(12, 'Soßentomate', 81, [], {
      crop_species_group: {
        id: 79, name: 'Tomate', display_name: 'Tomate', scientific_name: 'Solanum lycopersicum', member_count: 5,
      },
    });
    const basil = entry(3, 'Basilikum', 40, [
      item({ species: 79, species_name: 'Tomate', is_species_group: true, kind: 'good' }),
      item({ species: 81, species_name: 'Soßentomate', kind: 'bad' }),
    ]);

    const basilRows = buildLibraryCompanionRows(
      basil,
      [fleischtomate, sossentomate, basil],
      familyLabel,
      (name) => `${name} (alle Kulturarten)`,
    );
    expect(basilRows.map((row) => [row.label, row.kind, row.entry?.id ?? null])).toEqual([
      ['Tomate (alle Kulturarten)', 'good', null],
      ['Soßentomate', 'bad', 12],
    ]);

    const fleischRows = buildLibraryCompanionRows(
      fleischtomate,
      [fleischtomate, sossentomate, basil],
      familyLabel,
      (name) => `${name} (alle Kulturarten)`,
    );
    expect(fleischRows.map((row) => [row.label, row.kind])).toEqual([['Basilikum', 'good']]);

    const sossenRows = buildLibraryCompanionRows(
      sossentomate,
      [fleischtomate, sossentomate, basil],
      familyLabel,
      (name) => `${name} (alle Kulturarten)`,
    );
    expect(sossenRows.map((row) => [row.label, row.kind])).toEqual([['Basilikum', 'bad']]);
  });

  it('resolves a companion_species relation partner with its display name', () => {
    const groupRelation = relation({
      crop: 1,
      companion_species: 79,
      companion_species_display_name: 'Tomate',
      kind: 'good',
    });

    expect(relationPartner(groupRelation, 1)).toEqual({
      type: 'species',
      speciesId: 79,
      displayName: 'Tomate',
    });
  });
});
