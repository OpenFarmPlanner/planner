import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';

import type { Crop, CropCompanion, PublicCrop, PublicCropCompanion } from '../../api/types';
import { formRowsToLibraryItems, formRowsToReplaceItems } from '../companions';
import { resetPlantFamiliesCache } from '../plantFamilies';
import { publicCropToCropFormData } from '../publicCropFormAdapter';
import { CompanionsSection } from '../sections/CompanionsSection';
import { useCompanionFormRows } from '../useCompanionFormRows';

const api = vi.hoisted(() => ({
  listForCrop: vi.fn(),
  families: vi.fn(),
  species: vi.fn(),
}));

vi.mock('../../api/api', async () => {
  const actual = await vi.importActual<typeof import('../../api/api')>('../../api/api');
  return {
    ...actual,
    cropCompanionAPI: { listForCrop: api.listForCrop },
    plantFamilyAPI: { list: api.families },
    cropSpeciesAPI: { list: api.species },
  };
});

const TOMATO = { id: 1, name: 'Tomate', variety: '' } as Crop;
const POTATO = { id: 2, name: 'Kartoffel', variety: '' } as Crop;
const BASIL = { id: 3, name: 'Basilikum', variety: '' } as Crop;
const ROMA = { id: 4, name: 'Tomate', variety: 'Roma', general_crop: 1 } as Crop;
const CROPS = [TOMATO, POTATO, BASIL, ROMA];

const PAIR: CropCompanion = {
  id: 10, crop: 1, companion_crop: 2, companion_family: null, companion_text: '',
  kind: 'bad', reason: 'shared_pests_diseases', note: 'Krautfäule',
};

function Harness({ crop, isKulturForm, crops = CROPS }: { crop: Crop; isKulturForm: boolean; crops?: Crop[] }) {
  const state = useCompanionFormRows({ variant: 'project', crop, crops, isKulturForm });
  return (
    <>
      <CompanionsSection state={state} />
      <output data-testid="dirty">{String(state.dirty)}</output>
      <output data-testid="payload">{JSON.stringify(formRowsToReplaceItems(state.rows))}</output>
      <button type="button" onClick={() => state.validate()}>validate</button>
    </>
  );
}

beforeEach(() => {
  api.species.mockResolvedValue({ data: { results: [] } });
});

const payload = () => JSON.parse(screen.getByTestId('payload').textContent ?? '[]');

describe('CompanionsSection in the crop form', () => {
  beforeEach(() => {
    resetPlantFamiliesCache();
    api.families.mockResolvedValue({
      data: [{ botanical_name: 'Brassicaceae', translations: { de: 'Kreuzblütler' }, default_rotation_break_years: 3 }],
    });
    api.listForCrop.mockResolvedValue({ data: [PAIR] });
  });

  it('edits only explicitly selected note languages and retains drafts when switching', async () => {
    api.listForCrop.mockResolvedValue({ data: [{ ...PAIR, note_language_code: 'de', notes: { de: 'Quelle', en: 'Source' }, note: 'Quelle' }] });
    render(<Harness crop={TOMATO} isKulturForm />);
    await screen.findByDisplayValue('Quelle');
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Sprache der Nachbarnotizen' }));
    fireEvent.click(screen.getByRole('option', { name: 'English' }));
    expect(screen.getByLabelText('Notiz')).toHaveValue('Source');
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(payload()[0]).not.toHaveProperty('note');
    expect(payload()[0]).not.toHaveProperty('notes');
    fireEvent.change(screen.getByLabelText('Notiz'), { target: { value: 'Updated source' } });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Sprache der Nachbarnotizen' }));
    fireEvent.click(screen.getByRole('option', { name: 'Deutsch' }));
    expect(screen.getByLabelText('Notiz')).toHaveValue('Quelle');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(payload()[0].notes).toEqual({ en: 'Updated source' });
  });

  it("loads the Kultur's neighbours into their group and marks a shared pair", async () => {
    render(<Harness crop={TOMATO} isKulturForm />);

    const badGroup = await screen.findByTestId('companion-form-group-bad');
    const row = await within(badGroup).findByTestId('crop-companion-form-row');
    expect(api.listForCrop).toHaveBeenCalledWith(1);
    expect(within(row).getByRole('combobox', { name: /^Nachbar$/ })).toHaveValue('Kartoffel');
    expect(within(row).getByTestId('companion-shared-pair')).toHaveAccessibleName('Gilt auch für Kartoffel.');
    // A group without rows shows no heading; its add button stays below the groups.
    expect(screen.queryByTestId('companion-form-group-good')).toBeNull();
    expect(screen.queryByText('Gute Nachbarn')).toBeNull();
    expect(within(badGroup).getByRole('heading', { name: 'Schlechte Nachbarn' })).toBeInTheDocument();
    expect(screen.queryByTestId('companion-form-empty')).toBeNull();
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  it('shows one muted line and both add buttons while no neighbour is recorded', async () => {
    api.listForCrop.mockResolvedValue({ data: [] });
    render(<Harness crop={TOMATO} isKulturForm />);

    expect(await screen.findByText('Noch keine Nachbarn erfasst.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Gute Nachbarn' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Schlechte Nachbarn' })).toBeNull();
    const addGood = screen.getByRole('button', { name: 'Guten Nachbarn hinzufügen' });
    const addBad = screen.getByRole('button', { name: 'Schlechten Nachbarn hinzufügen' });
    // The line sits above the buttons; the buttons carry the kind's colour.
    expect(screen.getByText('Noch keine Nachbarn erfasst.').compareDocumentPosition(addGood) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
    expect(addGood).toHaveClass('MuiButton-colorSuccess');
    expect(addBad).toHaveClass('MuiButton-colorWarning');

    fireEvent.click(addGood);

    expect(screen.queryByText('Noch keine Nachbarn erfasst.')).toBeNull();
    const goodGroup = screen.getByTestId('companion-form-group-good');
    expect(within(goodGroup).getByRole('heading', { name: 'Gute Nachbarn' })).toBeInTheDocument();
    expect(screen.queryByTestId('companion-form-group-bad')).toBeNull();
    // The add buttons stay below the groups.
    expect(goodGroup.compareDocumentPosition(addBad) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('adds, edits and removes rows; the changes are saved with the form', async () => {
    render(<Harness crop={TOMATO} isKulturForm />);
    await screen.findAllByTestId('crop-companion-form-row');

    fireEvent.click(screen.getByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    const goodRow = within(screen.getByTestId('companion-form-group-good')).getByTestId('crop-companion-form-row');
    fireEvent.change(within(goodRow).getByRole('combobox', { name: /^Nachbar$/ }), { target: { value: 'Basil' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Basilikum' }));
    const badRow = within(screen.getByTestId('companion-form-group-bad')).getByTestId('crop-companion-form-row');
    fireEvent.click(within(badRow).getByRole('button', { name: 'Nachbar entfernen' }));

    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(payload()).toEqual([{
      companion_crop: 3, companion_family: null, companion_text: '', kind: 'good', reason: 'other',
    }]);
  });

  it('moves a neighbour to the other group', async () => {
    render(<Harness crop={TOMATO} isKulturForm />);
    const row = await screen.findByTestId('crop-companion-form-row');

    fireEvent.click(within(row).getByRole('button', { name: 'Zu den guten Nachbarn verschieben' }));

    expect(within(screen.getByTestId('companion-form-group-good')).getByTestId('crop-companion-form-row')).toBeInTheDocument();
    expect(payload()).toEqual([expect.objectContaining({ companion_crop: 2, kind: 'good' })]);
  });

  it('keeps typed text that matches nothing as a free-text neighbour', async () => {
    api.listForCrop.mockResolvedValue({ data: [] });
    render(<Harness crop={TOMATO} isKulturForm />);
    await waitFor(() => expect(api.listForCrop).toHaveBeenCalled());

    fireEvent.click(await screen.findByRole('button', { name: 'Schlechten Nachbarn hinzufügen' }));
    fireEvent.change(screen.getByRole('combobox', { name: /^Nachbar$/ }), { target: { value: 'Salbei' } });

    expect(payload()).toEqual([expect.objectContaining({ companion_crop: null, companion_text: 'Salbei', kind: 'bad' })]);
  });

  it('reports a row without a neighbour and a neighbour listed twice', async () => {
    render(<Harness crop={TOMATO} isKulturForm />);
    await screen.findAllByTestId('crop-companion-form-row');

    fireEvent.click(screen.getByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    const goodRows = within(screen.getByTestId('companion-form-group-good')).getAllByTestId('crop-companion-form-row');
    fireEvent.change(within(goodRows[1]).getByRole('combobox', { name: /^Nachbar$/ }), { target: { value: 'Kartoffel' } });
    fireEvent.click(screen.getByRole('button', { name: 'validate' }));

    expect(within(goodRows[0]).getByText('Bitte wähle einen Nachbarn.')).toBeInTheDocument();
    expect(within(goodRows[1]).getByText('Dieser Nachbar ist bereits erfasst.')).toBeInTheDocument();
  });

  it("shows a Sorte its Kultur's list read-only", async () => {
    render(<Harness crop={ROMA} isKulturForm={false} />);

    expect(await screen.findByText('Kartoffel')).toBeInTheDocument();
    expect(screen.getByText('Gleiche Schädlinge oder Krankheiten: Krautfäule')).toBeInTheDocument();
    expect(screen.getByText('Schlechte Nachbarn')).toBeInTheDocument();
    expect(api.listForCrop).toHaveBeenCalledWith(1);
    expect(screen.getByText(/werden im Formular von Tomate bearbeitet/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /hinzufügen/ })).not.toBeInTheDocument();
  });

  it('uses resolved crop names for a variety hint and its read-only neighbours', async () => {
    const crops = CROPS.map(crop => ({ ...crop, crop_display_name: crop.id === 2 ? 'Potato' : 'Tomato' }));
    render(<Harness crop={crops[3]} crops={crops} isKulturForm={false} />);
    expect(await screen.findByText('Potato', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('Die Nachbarn gelten für alle Sorten von Tomato und werden im Formular von Tomato bearbeitet.')).toBeInTheDocument();
    expect(screen.queryByText('Kartoffel')).not.toBeInTheDocument();
  });

  it('uses the resolved Kultur name in the empty variety hint too', async () => {
    api.listForCrop.mockResolvedValue({ data: [] });
    const crops = CROPS.map(crop => ({ ...crop, crop_display_name: 'Tomato' }));
    render(<Harness crop={crops[3]} crops={crops} isKulturForm={false} />);
    expect(await screen.findByText('Für Tomato sind noch keine Nachbarn erfasst. Sie gelten für alle Sorten und werden im Formular von Tomato bearbeitet.')).toBeInTheDocument();
  });

  it('refreshes option and selected labels without refetching relations or changing identity/note drafts', async () => {
    const initial = CROPS.map(crop => ({ ...crop, crop_display_name: crop.id === 2 ? 'Potato' : 'Tomato' }));
    const { result, rerender } = renderHook(({ crops }) => useCompanionFormRows({
      variant: 'project', crop: crops[0], crops, isKulturForm: true,
    }), { initialProps: { crops: initial } });
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.rows[0].target?.label).toBe('Potato');
    expect(result.current.options.some(option => option.label === 'Potato')).toBe(true);
    rerender({ crops: initial.map(crop => ({ ...crop, crop_display_name: crop.id === 2 ? 'Updated potato' : 'Tomato' })) });
    expect(result.current.rows[0].target?.label).toBe('Updated potato');
    expect(result.current.dirty).toBe(false);
    act(() => result.current.setRows(result.current.rows.map(row => ({
      ...row, note: 'Unsaved note', noteChanges: { de: 'Unsaved note' },
    }))));
    rerender({ crops: initial });
    expect(result.current.rows[0].target?.label).toBe('Potato');
    expect(result.current.rows[0].note).toBe('Unsaved note');
    expect(formRowsToReplaceItems(result.current.rows)[0]).toMatchObject({ companion_crop: 2, notes: { de: 'Unsaved note' } });
    expect(result.current.dirty).toBe(true);
    expect(api.listForCrop).toHaveBeenCalledTimes(1);
  });

  it('tells a Sorte in one sentence when its Kultur has no neighbours', async () => {
    api.listForCrop.mockResolvedValue({ data: [] });
    render(<Harness crop={ROMA} isKulturForm={false} />);

    expect(await screen.findByText(
      'Für Tomate sind noch keine Nachbarn erfasst. Sie gelten für alle Sorten und werden im Formular von Tomate bearbeitet.',
    )).toBeInTheDocument();
    expect(screen.queryByText('Die Nachbarn gelten für alle Sorten von Tomate und werden im Formular von Tomate bearbeitet.'))
      .toBeNull();
    expect(screen.queryByRole('button', { name: /hinzufügen/ })).not.toBeInTheDocument();
  });
});

describe('useCompanionFormRows in the library form', () => {
  beforeEach(() => {
    resetPlantFamiliesCache();
    api.families.mockResolvedValue({ data: [] });
  });

  it('offers library crop species and families and returns library items', () => {
    const entry = { id: 7, name: 'Tomate', variety: '', crop_species: 70 } as Crop;
    const entries = [entry, { id: 8, name: 'Fenchel', variety: '', crop_species: 80 } as Crop];
    const companions: PublicCropCompanion[] = [
      { species: 80, species_name: 'Fenchel', family: null, kind: 'bad', reason: 'allelopathy', note: '' },
    ];

    const { result } = renderHook(() => useCompanionFormRows({
      variant: 'publicLibrary', crop: entry, crops: entries, isKulturForm: true, libraryCompanions: companions,
    }));

    expect(result.current.allowFreeText).toBe(false);
    expect(result.current.options.map((option) => option.label)).toEqual(['Fenchel']);
    expect(formRowsToLibraryItems(result.current.rows)).toEqual(companions.map((item) => ({ ...item, note_language_code: 'de' })));
    act(() => result.current.setRows([]));
    expect(result.current.dirty).toBe(true);
  });
});

const FAMILIES = [
  { botanical_name: 'Solanaceae', translations: { de: 'Nachtschattengewächse' }, default_rotation_break_years: 3 },
  { botanical_name: 'Brassicaceae', translations: { de: 'Kreuzblütler' }, default_rotation_break_years: 3 },
  { botanical_name: 'Apiaceae', translations: { de: 'Doldenblütler' }, default_rotation_break_years: 3 },
];

/** Headings and options of the open list, in their order on screen. */
const openListLines = () => within(screen.getByRole('listbox'))
  .getAllByText((_content, element) => (
    element?.getAttribute('role') === 'option' || Boolean(element?.classList.contains('MuiAutocomplete-groupLabel'))
  ))
  .map((element) => element.textContent);

const openNeighborList = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
  fireEvent.mouseDown(screen.getByRole('combobox', { name: /^Nachbar$/ }));
  await screen.findByRole('listbox');
};

describe('neighbour options grouped by plant family', () => {
  beforeEach(() => {
    resetPlantFamiliesCache();
    api.families.mockResolvedValue({ data: FAMILIES });
    api.listForCrop.mockResolvedValue({ data: [] });
  });

  describe('in the project form', () => {
    const POTATO_PLANT = { id: 1, name: 'Kartoffel', variety: '', crop_family: 'Solanaceae' } as Crop;
    const PROJECT_CROPS = [
      POTATO_PLANT,
      { id: 2, name: 'Tomate', variety: '', crop_family: 'Solanaceae' },
      { id: 3, name: 'Aubergine', variety: '', crop_family: 'Solanaceae' },
      { id: 4, name: 'Basilikum', variety: '', crop_family: null },
      // A Sorte is no neighbour; the neighbours are Kulturen.
      { id: 5, name: 'Tomate', variety: 'Roma', crop_family: 'Solanaceae', general_crop: 2 },
      { id: 6, name: 'Rucola', variety: '', crop_family: null, effective_values: { crop_family: 'Brassicaceae' } },
    ] as Crop[];

    function ProjectHarness() {
      const state = useCompanionFormRows({ variant: 'project', crop: POTATO_PLANT, crops: PROJECT_CROPS, isKulturForm: true });
      return (
        <>
          <CompanionsSection state={state} />
          <output data-testid="payload">{JSON.stringify(formRowsToReplaceItems(state.rows))}</output>
        </>
      );
    }

    it('lists each family first, then its crops, and crops without a family last', async () => {
      render(<ProjectHarness />);
      await screen.findByText('Mischkultur');
      await waitFor(() => expect(api.families).toHaveBeenCalled());
      await openNeighborList();

      await waitFor(() => expect(openListLines()).toEqual([
        'Doldenblütler',
        'Doldenblütler (ganze Familie)',
        'Kreuzblütler',
        'Kreuzblütler (ganze Familie)',
        'Rucola',
        'Nachtschattengewächse',
        'Nachtschattengewächse (ganze Familie)',
        'Aubergine',
        'Tomate',
        'Ohne Pflanzenfamilie',
        'Basilikum',
      ]));
    });

    it("keeps the crop's own family pickable and shows only its name once chosen", async () => {
      render(<ProjectHarness />);
      await openNeighborList();

      fireEvent.click(await screen.findByRole('option', { name: 'Nachtschattengewächse (ganze Familie)' }));

      expect(screen.getByRole('combobox', { name: /^Nachbar$/ })).toHaveValue('Nachtschattengewächse');
      expect(payload()).toEqual([expect.objectContaining({ companion_family: 'Solanaceae', companion_crop: null })]);
    });

    it('shows a typed crop under its family heading', async () => {
      render(<ProjectHarness />);
      await openNeighborList();
      await screen.findByRole('option', { name: 'Tomate' });

      fireEvent.change(screen.getByRole('combobox', { name: /^Nachbar$/ }), { target: { value: 'Toma' } });

      await waitFor(() => expect(openListLines()).toEqual(['Nachtschattengewächse', 'Tomate']));
    });

    it('filters on the family name and keeps typed text as free text', async () => {
      render(<ProjectHarness />);
      await openNeighborList();
      await screen.findByRole('option', { name: 'Tomate' });
      const input = screen.getByRole('combobox', { name: /^Nachbar$/ });

      fireEvent.change(input, { target: { value: 'Kreuz' } });
      await waitFor(() => expect(openListLines()).toEqual(['Kreuzblütler', 'Kreuzblütler (ganze Familie)']));

      fireEvent.change(input, { target: { value: 'Salbei' } });
      expect(payload()).toEqual([expect.objectContaining({ companion_text: 'Salbei', companion_family: null })]);
    });
  });

  describe('in the library form', () => {
    const publicCrop = (overrides: Partial<PublicCrop>) => ({ variety: '', crop_family: null, ...overrides }) as PublicCrop;
    const OWN = publicCrop({ id: 1, name: 'Kartoffel', crop_species: 10, crop_family: 'Solanaceae' });
    const ENTRIES = [
      OWN,
      publicCrop({ id: 2, name: 'Kartoffel', crop_species: 10, variety: 'Linda', crop_family: 'Solanaceae' }),
      publicCrop({ id: 3, name: 'Tomate', crop_species: 20, crop_family: 'Solanaceae' }),
      publicCrop({ id: 4, name: 'Tomate', crop_species: 20, variety: 'Roma', crop_family: 'Solanaceae' }),
      // A second species-level entry of one species still offers it only once.
      publicCrop({ id: 5, name: 'Tomate', crop_species: 20, crop_family: 'Solanaceae' }),
      publicCrop({ id: 6, name: 'Basilikum', crop_species: 30 }),
      publicCrop({ id: 7, name: 'Ohne Art', crop_species: null, crop_family: 'Solanaceae' }),
    ];

    function LibraryHarness() {
      const state = useCompanionFormRows({
        variant: 'publicLibrary',
        crop: publicCropToCropFormData(OWN, 'metric'),
        crops: ENTRIES.map((entry) => publicCropToCropFormData(entry, 'metric')),
        isKulturForm: true,
      });
      return <CompanionsSection state={state} />;
    }

    it("offers the other species once each, grouped by family, without the entry's own", async () => {
      render(<LibraryHarness />);
      await openNeighborList();

      await waitFor(() => expect(openListLines()).toEqual([
        'Doldenblütler',
        'Doldenblütler (ganze Familie)',
        'Kreuzblütler',
        'Kreuzblütler (ganze Familie)',
        'Nachtschattengewächse',
        'Nachtschattengewächse (ganze Familie)',
        'Tomate',
        'Ohne Pflanzenfamilie',
        'Basilikum',
      ]));
    });
  });
});

describe('typing a species group name', () => {
  const GROUP = {
    id: 90, name: 'Tomate', display_name: 'Tomate', family: '', is_species_group: true,
    species_group: { member_names: ['Soßentomate', 'Fleischtomate', 'Salattomate'] },
  };
  const LABEL = 'Tomate (alle Kulturarten)';
  const OWNER = { id: 2, name: 'Kartoffel', variety: '' } as Crop;

  beforeEach(() => {
    resetPlantFamiliesCache();
    api.families.mockResolvedValue({ data: [] });
    api.listForCrop.mockResolvedValue({ data: [] });
    api.species.mockResolvedValue({ data: { results: [GROUP] } });
  });

  function GroupHarness({ crops }: { crops: Crop[] }) {
    const state = useCompanionFormRows({ variant: 'project', crop: OWNER, crops, isKulturForm: true });
    return (
      <>
        <CompanionsSection state={state} />
        <output data-testid="payload">{JSON.stringify(formRowsToReplaceItems(state.resolvedRows))}</output>
        <button type="button" onClick={() => state.validate()}>validate</button>
      </>
    );
  }

  const addRow = async (crops: Crop[] = [OWNER]) => {
    render(<GroupHarness crops={crops} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    const input = screen.getByRole('combobox', { name: /^Nachbar$/ });
    // The group is loaded once its option is listed.
    fireEvent.mouseDown(input);
    await screen.findByRole('option', { name: LABEL });
    act(() => input.focus());
    return input;
  };
  const type = (input: HTMLElement, text: string) => {
    for (let length = 1; length <= text.length; length += 1) {
      fireEvent.change(input, { target: { value: text.slice(0, length) } });
      expect(input).toHaveValue(text.slice(0, length));
    }
  };
  const deleteAll = (input: HTMLElement) => {
    for (let text = (input as HTMLInputElement).value.slice(0, -1); ; text = text.slice(0, -1)) {
      fireEvent.change(input, { target: { value: text } });
      expect(input).toHaveValue(text);
      if (!text) return;
    }
  };

  it('never rewrites the text while typing or deleting, also after a chosen group', async () => {
    const input = await addRow();

    type(input, 'Tomate');
    deleteAll(input);
    fireEvent.change(input, { target: { value: 'Toma' } });
    fireEvent.click(await screen.findByRole('option', { name: LABEL }));
    expect(input).toHaveValue(LABEL);
    deleteAll(input);
    expect(payload()).toEqual([]);
  });

  it('keeps a longer name starting with the group name as free text', async () => {
    const input = await addRow();

    type(input, 'Tomate gelb');
    fireEvent.blur(input);

    expect(input).toHaveValue('Tomate gelb');
    expect(payload()).toEqual([expect.objectContaining({ companion_text: 'Tomate gelb' })]);
  });

  it.each([
    ['leaving the field', (input: HTMLElement) => fireEvent.blur(input)],
    ['pressing Enter', (input: HTMLElement) => fireEvent.keyDown(input, { key: 'Enter' })],
    ['saving', () => fireEvent.click(screen.getByRole('button', { name: 'validate' }))],
  ])('resolves an exact name to the species group on %s', async (_action, finish) => {
    const input = await addRow([OWNER, { id: 1, name: 'Tomate', variety: '' } as Crop]);

    type(input, 'tomate');
    finish(input);

    await waitFor(() => expect(input).toHaveValue(LABEL));
    expect(payload()).toEqual([expect.objectContaining({ companion_species: 90, companion_text: '' })]);
  });

  it('resolves the typed group label to the group', async () => {
    const input = await addRow([OWNER, { id: 1, name: 'Tomate', variety: '' } as Crop]);

    type(input, LABEL.toLowerCase());
    fireEvent.blur(input);

    expect(input).toHaveValue(LABEL);
    expect(payload()).toEqual([expect.objectContaining({ companion_species: 90 })]);
  });

  it('keeps a stored free-text neighbour named like the group', async () => {
    api.listForCrop.mockResolvedValue({
      data: [{ ...PAIR, crop: 2, companion_crop: null, companion_text: 'Tomate' }],
    });
    render(<GroupHarness crops={[OWNER]} />);
    const input = await screen.findByRole('combobox', { name: /^Nachbar$/ });
    fireEvent.mouseDown(input);
    await screen.findByRole('option', { name: LABEL });
    fireEvent.blur(input);
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'validate' }));

    expect(input).toHaveValue('Tomate');
    expect(payload()).toEqual([expect.objectContaining({ companion_crop: null, companion_text: 'Tomate' })]);
  });

  it('leaves Enter alone when the typed text names nothing', async () => {
    const input = await addRow();

    type(input, 'Salbei');

    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
    expect(payload()).toEqual([expect.objectContaining({ companion_text: 'Salbei' })]);
  });

  it('saves a typed group name as the group without the field being left first', async () => {
    const input = await addRow();

    type(input, 'Tomate');

    expect(payload()).toEqual([expect.objectContaining({ companion_species: 90, companion_text: '' })]);
  });

  it('keeps an explicitly chosen crop of the same name', async () => {
    const input = await addRow([OWNER, { id: 1, name: 'Tomate', variety: '' } as Crop]);

    fireEvent.click(screen.getByRole('option', { name: 'Tomate' }));
    fireEvent.blur(input);
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'validate' }));

    expect(input).toHaveValue('Tomate');
    expect(payload()).toEqual([expect.objectContaining({ companion_crop: 1 })]);
  });

  it('keeps a saved relation to the crop of the same name', async () => {
    api.listForCrop.mockResolvedValue({
      data: [{ ...PAIR, crop: 1, companion_crop: 2 }],
    });
    render(<GroupHarness crops={[OWNER, { id: 1, name: 'Tomate', variety: '' } as Crop]} />);
    const input = await screen.findByRole('combobox', { name: /^Nachbar$/ });

    fireEvent.blur(input);

    expect(input).toHaveValue('Tomate');
    expect(payload()).toEqual([expect.objectContaining({ companion_crop: 1 })]);
  });

  it('lists the covered crop species below a chosen group, errors first', async () => {
    const input = await addRow();
    expect(screen.queryByText(/^Umfasst:/)).toBeNull();

    fireEvent.click(screen.getByRole('option', { name: LABEL }));

    expect(screen.getByText('Umfasst: Fleischtomate, Salattomate, Soßentomate')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    const second = screen.getAllByRole('combobox', { name: /^Nachbar$/ })[1];
    type(second, 'Tomate');
    fireEvent.click(screen.getByRole('button', { name: 'validate' }));
    expect(screen.getByText('Dieser Nachbar ist bereits erfasst.')).toBeInTheDocument();
    expect(screen.getAllByText(/^Umfasst:/)).toHaveLength(1);
    expect(input).toHaveValue(LABEL);
  });

  it('asks for a neighbour when only spaces were typed', async () => {
    const input = await addRow();

    fireEvent.change(input, { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'validate' }));

    expect(screen.getByText('Bitte wähle einen Nachbarn.')).toBeInTheDocument();
    expect(payload()).toEqual([]);
  });

  it('matches a name typed in the library form when the field is left', async () => {
    function LibraryHarness() {
      const state = useCompanionFormRows({
        variant: 'publicLibrary', crop: { id: 7, name: 'Kartoffel', variety: '', crop_species: 70 } as Crop,
        isKulturForm: true,
      });
      return (
        <>
          <CompanionsSection state={state} />
          <output data-testid="payload">{JSON.stringify(formRowsToLibraryItems(state.resolvedRows))}</output>
        </>
      );
    }
    render(<LibraryHarness />);
    fireEvent.click(await screen.findByRole('button', { name: 'Guten Nachbarn hinzufügen' }));
    const input = screen.getByRole('combobox', { name: /^Nachbar$/ });
    fireEvent.mouseDown(input);
    await screen.findByRole('option', { name: LABEL });
    act(() => input.focus());

    type(input, 'Tomate');
    fireEvent.blur(input);

    expect(input).toHaveValue(LABEL);
    expect(payload()).toEqual([expect.objectContaining({ species: 90 })]);
    expect(screen.getByText(/^Umfasst:/)).toBeInTheDocument();
  });
});
