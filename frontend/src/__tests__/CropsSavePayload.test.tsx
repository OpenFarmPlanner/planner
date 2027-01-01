import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import type { ReactElement } from 'react';
import Crops from '../pages/Crops';
import { buildCropSavePayload } from '../pages/cropsSaveUtils';
import { CommandProvider } from '../commands/CommandProvider';
import { FocusManagerProvider } from '../focus/FocusManager';
import type { Crop } from '../api/types';
import type { FirstVarietyDraft } from '../crops/CropForm';

const { listMock, updateMock, createMock, saveCropMock, saveFirstVarietyMock } = vi.hoisted(() => ({
  listMock: vi.fn(),
  updateMock: vi.fn(),
  createMock: vi.fn(),
  saveCropMock: vi.fn(),
  saveFirstVarietyMock: vi.fn<() => FirstVarietyDraft | undefined>(() => undefined),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: {
      ...actual.cropAPI,
      list: listMock,
      listAll: async () => (await listMock()).data,
      update: updateMock,
      create: createMock,
    },
  };
});

vi.mock('../crops/CropDetail', () => ({
  CropDetail: ({
    crops,
    selectedCropId,
    onCropSelect,
    onEditCrop,
    onCreateCrop,
  }: {
    crops: Crop[];
    selectedCropId?: number;
    onCropSelect: (crop: Crop | null) => void;
    onEditCrop?: (crop: Crop) => void;
    onCreateCrop?: () => void;
  }): ReactElement => (
    <div>
      <button
        type="button"
        onClick={() => onCropSelect({
          id: 1,
          name: 'Karotte',
          variety: 'Nantaise',
          supplier: { id: 10, name: 'Bingenheimer' },
          row_spacing_cm: 20,
          row_spacing_m: 0.2,
        } as Crop)}
      >
        select-crop
      </button>
      <div data-testid="crop-list">{crops.map((crop) => crop.name).join(', ')}</div>
      <div data-testid="selected-crop-id">{selectedCropId ?? 'none'}</div>
      <button type="button" onClick={() => onCreateCrop?.()}>Kultur hinzufügen</button>
      <button type="button" onClick={() => crops[0] && onEditCrop?.(crops[0])}>Kultur bearbeiten</button>
    </div>
  ),
}));

vi.mock('../crops/CropForm', () => ({
  CropForm: ({ onSave }: { onSave: (crop: Crop, firstVariety?: FirstVarietyDraft) => Promise<void> }): ReactElement => (
    <button
      type="button"
      onClick={() => void onSave(saveCropMock(), saveFirstVarietyMock())}
    >
      submit-edit
    </button>
  ),
}));

vi.mock('../auth/useAuth', () => ({
  useAuth: () => ({
    user: { id: 1, email: 'tester@example.com', display_name: 'Tester' },
  }),
}));

vi.mock('../hooks/useProjectRequirement', () => ({
  useProjectRequirement: () => ({
    shouldShowProjectRequiredState: false,
    missingProjectReason: null,
  }),
}));

describe('Crops save payload', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Karotte', variety: 'Nantaise', supplier: { id: 10, name: 'Bingenheimer' } },
        ],
      },
    });

    updateMock.mockResolvedValue({
      data: { id: 1, name: 'Karotte', variety: 'Nantaise' },
    });
    createMock.mockResolvedValue({
      data: { id: 2, name: 'Neue Kultur', variety: 'Nova' },
    });
  });

  it('strips legacy meter spacing fields and normalizes seed_rate_unit (g per plant)', async () => {
    saveCropMock.mockReturnValue({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      supplier: { id: 10, name: 'Bingenheimer' },
      row_spacing_cm: 35,
      row_spacing_m: 0.2,
      seed_rate_unit: 'g per plant' as unknown as Crop['seed_rate_unit'],
    } as Crop);

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'select-crop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kultur bearbeiten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));

    const payload = updateMock.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.row_spacing_cm).toBe(35);
    expect(payload.row_spacing_m).toBeUndefined();
    expect(payload.distance_within_row_m).toBeUndefined();
    expect(payload.sowing_depth_m).toBeUndefined();
    expect(payload.seed_rate_unit).toBe('seeds_per_plant');
  });

  it('normalizes gram-per-100-sqm style values to g_per_m2', async () => {
    saveCropMock.mockReturnValue({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      supplier: { id: 10, name: 'Bingenheimer' },
      seed_rate_unit: 'Gramm pro 100 Quadratmeter' as unknown as Crop['seed_rate_unit'],
    } as Crop);

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'select-crop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kultur bearbeiten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    const payload = updateMock.mock.calls[0][1] as Record<string, unknown>;
    expect(payload.seed_rate_unit).toBe('g_per_m2');
  });

  it('normalizes legacy dash seed rate units to empty values', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      seed_rate_unit: '-' as unknown as Crop['seed_rate_unit'],
      seed_rate_direct_unit: '-' as unknown as Crop['seed_rate_direct_unit'],
      seed_rate_pre_cultivation_unit: '-' as unknown as Crop['seed_rate_pre_cultivation_unit'],
    } as Crop);

    expect(payload.seed_rate_unit).toBeNull();
    expect(payload.seed_rate_direct_unit).toBeNull();
    expect(payload.seed_rate_pre_cultivation_unit).toBeNull();
  });

  it('clears seed rate fallback fields when method-specific amounts are removed', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      cultivation_types: ['direct_sowing', 'pre_cultivation'],
      seed_rate_direct_value: null,
      seed_rate_direct_unit: 'g_per_m2',
      seed_rate_pre_cultivation_value: null,
      seed_rate_pre_cultivation_unit: 'g_per_m2',
      seed_rate_value: 150,
      seed_rate_unit: 'g_per_m2',
      seed_rate_by_cultivation: {
        direct_sowing: { value: 150, unit: 'g_per_m2' },
        pre_cultivation: { value: 20, unit: 'g_per_m2' },
      },
    } as Crop);

    expect(payload.seed_rate_by_cultivation).toBeNull();
    expect(payload.seed_rate_value).toBeNull();
    expect(payload.seed_rate_unit).toBeNull();
    expect(payload.seed_rate_direct_unit).toBe('g_per_m2');
    expect(payload.seed_rate_pre_cultivation_unit).toBe('g_per_m2');
  });

  it('does not echo the loaded seed requirements after pre-cultivation is removed (#905)', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Kohlrabi',
      variety: '',
      cultivation_type: 'direct_sowing',
      cultivation_types: ['direct_sowing'],
      seed_rate_pre_cultivation_value: 1,
      seed_rate_pre_cultivation_unit: 'seeds_per_plant',
      seed_requirements: {
        pre_cultivation: { value: 1, unit: 'seeds_per_plant', safety_percent: 18 },
      },
    } as Crop);

    expect(payload).not.toHaveProperty('seed_requirements');
    expect(payload.cultivation_types).toEqual(['direct_sowing']);
    expect(payload.seed_rate_by_cultivation).toBeNull();
  });

  it('drops stored seed rates of cultivation types the crop no longer has', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Gurke',
      variety: '',
      cultivation_types: ['direct_sowing'],
      seed_rate_by_cultivation: {
        direct_sowing: { value: 2, unit: 'seeds_per_plant' },
        pre_cultivation: { value: 1, unit: 'seeds_per_plant' },
      },
    } as Crop);

    expect(payload.seed_rate_by_cultivation).toEqual({
      direct_sowing: { value: 2, unit: 'seeds_per_plant' },
    });
  });

  it('derives fallback seed rate fields from current method-specific amounts', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      cultivation_types: ['direct_sowing'],
      seed_rate_direct_value: 0.125,
      seed_rate_direct_unit: 'g_per_m2',
      seed_rate_value: 150,
      seed_rate_unit: 'g_per_m2',
      seed_rate_by_cultivation: {
        direct_sowing: { value: 150, unit: 'g_per_m2' },
      },
    } as Crop);

    expect(payload.seed_rate_by_cultivation).toEqual({
      direct_sowing: { value: 0.125, unit: 'g_per_m2' },
    });
    expect(payload.seed_rate_value).toBe(0.125);
    expect(payload.seed_rate_unit).toBe('g_per_m2');
  });

  it('keeps empty legacy seed rate fields null when only method-specific rates are set (#2481)', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Zucchini',
      variety: 'Costata Romanesco',
      cultivation_types: ['pre_cultivation'],
      seed_rate_pre_cultivation_value: 1,
      seed_rate_pre_cultivation_unit: 'seeds_per_plant',
      seed_rate_value: null,
      seed_rate_unit: null,
      seed_rate_by_cultivation: {
        pre_cultivation: { value: 1, unit: 'seeds_per_plant' },
      },
    } as Crop);

    expect(payload.seed_rate_by_cultivation).toEqual({
      pre_cultivation: { value: 1, unit: 'seeds_per_plant' },
    });
    expect(payload.seed_rate_value).toBeNull();
    expect(payload.seed_rate_unit).toBeNull();
  });

  it('preserves empty cultivation_types on an inheriting linked variety instead of defaulting to pre_cultivation (#2569)', () => {
    const payload = buildCropSavePayload({
      id: 42,
      name: 'Karotte',
      variety: 'Rodelika',
      crop_species: 7,
      cultivation_type: '',
      cultivation_types: [],
      effective_values: {
        cultivation_type: 'direct_sowing',
        cultivation_types: ['direct_sowing'],
      },
      seed_rate_direct_value: 2.5,
      seed_rate_direct_unit: 'g_per_m2',
    } as Crop);

    expect(payload.cultivation_types).toEqual([]);
    expect(payload.cultivation_type).toBe('');
    expect(payload.seed_rate_by_cultivation).toEqual({
      direct_sowing: { value: 2.5, unit: 'g_per_m2' },
    });
  });

  it('still defaults empty cultivation_types to pre_cultivation on general crops while leaving unlinked varieties empty (#2569, #3387)', () => {
    const generalPayload = buildCropSavePayload({
      id: 10,
      name: 'Karotte',
      variety: '',
      crop_species: 7,
      cultivation_type: '',
      cultivation_types: [],
    } as Crop);
    expect(generalPayload.cultivation_types).toEqual(['pre_cultivation']);

    const unlinkedPayload = buildCropSavePayload({
      id: 11,
      name: 'Karotte',
      variety: 'Freitext',
      crop_species: null,
      cultivation_type: '',
      cultivation_types: [],
    } as Crop);
    expect(unlinkedPayload.cultivation_types).toEqual([]);
    expect(unlinkedPayload.cultivation_type).toBe('');
  });

  it('includes supplier_data row ids so nested records update instead of duplicate create', async () => {
    saveCropMock.mockReturnValue({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      supplier_data: [
        {
          id: 77,
          supplier_id: 10,
          supplier_name: 'Bingenheimer',
          packaging_sizes: [{ size_value: 25, size_unit: 'g' }],
        },
      ],
    } as unknown as Crop);

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'select-crop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kultur bearbeiten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    const payload = updateMock.mock.calls[0][1] as { supplier_data_input?: Array<{ id?: number }> };
    expect(payload.supplier_data_input?.[0]?.id).toBe(77);
  });

  it('never echoes the read-only offers and image of the loaded crop (#2377)', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Karotte',
      supplier_data: [{ id: 77, supplier_id: 10, packaging_sizes: [] }],
      image_file: { id: 5, storage_path: 'crops/karotte.png' },
    } as unknown as Crop);
    const sent = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    expect(sent).not.toHaveProperty('supplier_data');
    expect(sent).not.toHaveProperty('image_file');
    expect(payload.supplier_data_input?.[0]?.id).toBe(77);
  });

  it('prefers edited supplier_id over stale nested supplier data in supplier rows', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      supplier_data: [
        {
          id: 77,
          supplier: { id: 10, name: 'Lieferant2' },
          supplier_id: 11,
          supplier_name: 'Reinsaat',
          packaging_sizes: [{ size_value: 25, size_unit: 'g' }],
        },
      ],
    } as unknown as Crop);

    expect(payload.supplier_data_input).toHaveLength(1);
    expect(payload.supplier_data_input?.[0]).toEqual(expect.objectContaining({
      id: 77,
      supplier_id: 11,
      supplier_name: 'Reinsaat',
    }));
  });

  it('sends all supplier rows in supplier_data_input when saving', async () => {
    saveCropMock.mockReturnValue({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      supplier_data: [
        {
          id: 77,
          supplier_id: 10,
          supplier_name: 'Bingenheimer',
          supplier_product_name: 'Karotten-Saatgut',
          packaging_sizes: [{ size_value: 25, size_unit: 'g' }],
        },
        {
          id: 78,
          supplier_id: 11,
          supplier_name: 'Dreschflegel',
          supplier_product_name: 'Möhren Premium',
          packaging_sizes: [{ size_value: 50, size_unit: 'g' }],
        },
      ],
      thousand_kernel_weight_g: 3.5,
    } as unknown as Crop);

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'select-crop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kultur bearbeiten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    const payload = updateMock.mock.calls[0][1] as { supplier_data_input?: Array<{ id?: number }>; thousand_kernel_weight_g?: number };
    expect(payload.supplier_data_input).toHaveLength(2);
    expect(payload.supplier_data_input?.map((row) => row.id)).toEqual([77, 78]);
    expect(payload.thousand_kernel_weight_g).toBe(3.5);
  });

  it('omits empty supplier information rows from the save payload', () => {
    const payload = buildCropSavePayload({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      supplier_data: [
        { packaging_sizes: [] },
        {
          supplier_id: 10,
          supplier_name: 'Bingenheimer',
          packaging_sizes: [{ size_value: 25, size_unit: 'g' }],
        },
      ],
    } as unknown as Crop);

    expect(payload.supplier_data_input).toHaveLength(1);
    expect(payload.supplier_data_input?.[0]).toEqual(expect.objectContaining({ supplier_id: 10 }));
  });

  it('replaces the local crop entry with the saved API response after editing', async () => {
    listMock.mockResolvedValue({
      data: {
        count: 1,
        next: null,
        previous: null,
        results: [
          { id: 1, name: 'Karotte', variety: 'Nantaise', seed_rate_direct_value: 150 },
        ],
      },
    });
    updateMock.mockResolvedValue({
      data: {
        id: 1,
        name: 'Karotte aktualisiert',
        variety: 'Nantaise',
        seed_rate_direct_value: null,
        seed_rate_direct_unit: 'g_per_m2',
        seed_rate_by_cultivation: null,
        seed_rate_value: null,
        seed_rate_unit: null,
      },
    });
    saveCropMock.mockReturnValue({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      seed_rate_direct_value: null,
      seed_rate_direct_unit: 'g_per_m2',
    } as Crop);

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'select-crop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kultur bearbeiten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('crop-list')).toHaveTextContent('Karotte aktualisiert'));
  });

  it('shows and selects newly created crop immediately after save', async () => {
    listMock
      .mockResolvedValueOnce({
        data: {
          count: 1,
          next: null,
          previous: null,
          results: [{ id: 1, name: 'Karotte', variety: 'Nantaise' }],
        },
      })
      .mockResolvedValueOnce({
        data: {
          count: 2,
          next: null,
          previous: null,
          results: [
            { id: 1, name: 'Karotte', variety: 'Nantaise' },
            { id: 2, name: 'Neue Kultur', variety: 'Nova' },
          ],
        },
      });
    saveCropMock.mockReturnValue({
      name: 'Neue Kultur',
      variety: 'Nova',
    } as Crop);

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Kultur hinzufügen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('crop-list')).toHaveTextContent('Karotte, Neue Kultur'));
    expect(screen.getByTestId('selected-crop-id')).toHaveTextContent('2');
  });

  it('also creates a first variety, inheriting the entered values, when a variety name was provided', async () => {
    listMock
      .mockResolvedValueOnce({
        data: {
          count: 1,
          next: null,
          previous: null,
          results: [{ id: 1, name: 'Karotte', variety: 'Nantaise' }],
        },
      })
      .mockResolvedValueOnce({
        data: {
          count: 3,
          next: null,
          previous: null,
          results: [
            { id: 1, name: 'Karotte', variety: 'Nantaise' },
            { id: 2, name: 'Neue Kultur', variety: '' },
            { id: 3, name: 'Neue Kultur', variety: 'Nova' },
          ],
        },
      });
    createMock
      .mockResolvedValueOnce({ data: { id: 2, name: 'Neue Kultur', variety: '', crop_species: null } })
      .mockResolvedValueOnce({ data: { id: 3, name: 'Neue Kultur', variety: 'Nova' } });
    saveCropMock.mockReturnValue({
      name: 'Neue Kultur',
      variety: '',
      // The form loads the API's alias, which is never sent back (#3500).
      growth_duration_days: 70,
      growth_duration_pre_cultivation_days: 70,
      row_spacing_cm: 30,
      seed_rate_direct_value: 12,
      seed_rate_direct_unit: 'seeds_per_lfm',
      crop_family: 'Doldenblütler',
      nutrient_demand: 'medium',
      rotation_break_years: 4,
    } as Crop);
    saveFirstVarietyMock.mockReturnValueOnce({ name: 'Nova' });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Kultur hinzufügen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(2));
    const cropPayload = createMock.mock.calls[0][0] as Record<string, unknown>;
    const varietyPayload = createMock.mock.calls[1][0] as Record<string, unknown>;
    expect(cropPayload.variety).toBe('');
    expect(cropPayload.crop_family).toBe('Doldenblütler');
    expect(cropPayload.nutrient_demand).toBe('medium');
    expect(cropPayload.rotation_break_years).toBe(4);
    expect(cropPayload.growth_duration_pre_cultivation_days).toBeUndefined();
    expect(cropPayload.row_spacing_cm).toBeUndefined();
    expect(cropPayload.seed_rate_direct_value).toBeUndefined();
    expect(cropPayload.seed_rate_direct_unit).toBeNull();
    expect(varietyPayload.name).toBe('Neue Kultur');
    expect(varietyPayload.variety).toBe('Nova');
    expect(cropPayload).not.toHaveProperty('growth_duration_days');
    expect(varietyPayload).not.toHaveProperty('growth_duration_days');
    expect(varietyPayload.growth_duration_pre_cultivation_days).toBe(70);
    expect(varietyPayload.row_spacing_cm).toBe(30);
    expect(varietyPayload.seed_rate_direct_value).toBe(12);
    expect(varietyPayload.seed_rate_direct_unit).toBe('seeds_per_lfm');
    expect(varietyPayload.crop_family).toBe('Doldenblütler');

    expect(screen.getByTestId('selected-crop-id')).toHaveTextContent('3');
    await waitFor(() => expect(screen.getByTestId('crop-list')).toHaveTextContent('Karotte, Neue Kultur'));
  });

  it('copies first-variety values to the general crop after explicit opt-in', async () => {
    listMock
      .mockResolvedValueOnce({
        data: {
          count: 1,
          next: null,
          previous: null,
          results: [{ id: 1, name: 'Karotte', variety: 'Nantaise' }],
        },
      })
      .mockResolvedValueOnce({
        data: {
          count: 3,
          next: null,
          previous: null,
          results: [
            { id: 1, name: 'Karotte', variety: 'Nantaise' },
            { id: 2, name: 'Neue Kultur', variety: '' },
            { id: 3, name: 'Neue Kultur', variety: 'Nova' },
          ],
        },
      });
    createMock
      .mockResolvedValueOnce({ data: { id: 2, name: 'Neue Kultur', variety: '', crop_species: null } })
      .mockResolvedValueOnce({ data: { id: 3, name: 'Neue Kultur', variety: 'Nova' } });
    saveCropMock.mockReturnValue({
      name: 'Neue Kultur',
      variety: '',
      growth_duration_pre_cultivation_days: 70,
      row_spacing_cm: 30,
      seed_rate_direct_value: 12,
      seed_rate_direct_unit: 'seeds_per_lfm',
      expected_yield: 2.5,
    } as Crop);
    saveFirstVarietyMock.mockReturnValueOnce({ name: 'Nova', copyValuesToCrop: true });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Kultur hinzufügen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(2));
    const cropPayload = createMock.mock.calls[0][0] as Record<string, unknown>;
    const varietyPayload = createMock.mock.calls[1][0] as Record<string, unknown>;
    expect(cropPayload.copy_values_to_crop).toBeUndefined();
    expect(cropPayload.growth_duration_pre_cultivation_days).toBe(70);
    expect(cropPayload.row_spacing_cm).toBe(30);
    expect(cropPayload.seed_rate_direct_value).toBe(12);
    expect(cropPayload.seed_rate_direct_unit).toBe('seeds_per_lfm');
    expect(cropPayload.expected_yield).toBe(2.5);
    expect(varietyPayload.copy_values_to_crop).toBe(true);
  });

  it('creates the library link on the general Kultur and lets the first variety inherit its values', async () => {
    listMock
      .mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] } })
      .mockResolvedValueOnce({ data: { count: 0, next: null, previous: null, results: [] } });
    createMock
      .mockResolvedValueOnce({ data: { id: 2, name: 'Tomate', variety: '', crop_species: 7 } })
      .mockResolvedValueOnce({ data: { id: 3, name: 'Tomate', variety: 'Nova' } });
    saveCropMock.mockReturnValue({
      name: 'Tomate',
      variety: '',
      crop_species: 7,
      link_public_crop: 40,
      growth_duration_pre_cultivation_days: 80,
      harvest_duration_days: 21,
    } as Crop);
    saveFirstVarietyMock.mockReturnValueOnce({
      name: 'Nova',
      libraryLinkValues: { growth_duration_pre_cultivation_days: 80, harvest_duration_days: 30 },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Kultur hinzufügen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(2));
    const cropPayload = createMock.mock.calls[0][0] as Record<string, unknown>;
    const varietyPayload = createMock.mock.calls[1][0] as Record<string, unknown>;
    expect(cropPayload.link_public_crop).toBe(40);
    expect(cropPayload.growth_duration_pre_cultivation_days).toBe(80);
    expect(cropPayload.harvest_duration_days).toBe(30);
    expect(varietyPayload.link_public_crop).toBeUndefined();
    // A value equal to the library's is inherited from the Kultur, not copied.
    expect(varietyPayload.growth_duration_pre_cultivation_days).toBeUndefined();
    // A value the user kept as their own stays on the Sorte.
    expect(varietyPayload.harvest_duration_days).toBe(21);
  });

  it('creates only the first variety when the crop name already exists', async () => {
    listMock
      .mockResolvedValueOnce({
        data: {
          count: 1,
          next: null,
          previous: null,
          results: [{ id: 10, name: 'Bohne', variety: '', crop_species: 6 }],
        },
      })
      .mockResolvedValueOnce({
        data: {
          count: 2,
          next: null,
          previous: null,
          results: [
            { id: 10, name: 'Bohne', variety: '', crop_species: 6 },
            { id: 11, name: 'Bohne', variety: 'Faraday', crop_species: 6 },
          ],
        },
      });
    createMock.mockResolvedValueOnce({ data: { id: 11, name: 'Bohne', variety: 'Faraday', crop_species: 6 } });
    saveCropMock.mockReturnValue({
      name: 'Bohne',
      variety: '',
      crop_species: 6,
      row_spacing_cm: 30,
    } as Crop);
    saveFirstVarietyMock.mockReturnValueOnce({ name: 'Faraday' });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Kultur hinzufügen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    const varietyPayload = createMock.mock.calls[0][0] as Record<string, unknown>;
    expect(varietyPayload.name).toBe('Bohne');
    expect(varietyPayload.variety).toBe('Faraday');
    expect(varietyPayload.crop_species).toBe(6);
    expect(varietyPayload.row_spacing_cm).toBe(30);
    expect(screen.getByTestId('selected-crop-id')).toHaveTextContent('11');
    await waitFor(() => expect(screen.getByTestId('crop-list')).toHaveTextContent('Bohne, Bohne'));
  });

  it('applies the library draft to the first variety when one was picked from the suggestions', async () => {
    listMock
      .mockResolvedValueOnce({
        data: { count: 0, next: null, previous: null, results: [] },
      })
      .mockResolvedValueOnce({
        data: {
          count: 2,
          next: null,
          previous: null,
          results: [
            { id: 2, name: 'Tomate', variety: '' },
            { id: 3, name: 'Tomate', variety: 'Moneymaker' },
          ],
        },
      });
    createMock
      .mockResolvedValueOnce({ data: { id: 2, name: 'Tomate', variety: '', crop_species: 7 } })
      .mockResolvedValueOnce({ data: { id: 3, name: 'Tomate', variety: 'Moneymaker' } });
    saveCropMock.mockReturnValue({
      name: 'Tomate',
      variety: '',
      crop_species: 7,
      growth_duration_pre_cultivation_days: 80,
    } as Crop);
    saveFirstVarietyMock.mockReturnValueOnce({
      name: 'Moneymaker',
      draft: {
        variety: 'Moneymaker',
        growth_duration_pre_cultivation_days: 95,
        source_public_crop: 42,
        source_public_version: 3,
        origin_type: 'imported',
      },
    });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Kultur hinzufügen' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(createMock).toHaveBeenCalledTimes(2));
    const cropPayload = createMock.mock.calls[0][0] as Record<string, unknown>;
    const varietyPayload = createMock.mock.calls[1][0] as Record<string, unknown>;
    // The general crop only keeps species-level values; only the variety takes the draft.
    expect(cropPayload.growth_duration_pre_cultivation_days).toBeUndefined();
    expect(varietyPayload.name).toBe('Tomate');
    expect(varietyPayload.variety).toBe('Moneymaker');
    expect(varietyPayload.growth_duration_pre_cultivation_days).toBe(95);
    expect(varietyPayload.source_public_crop).toBe(42);
    expect(varietyPayload.source_public_version).toBe(3);
    expect(varietyPayload.origin_type).toBe('imported');
  });

  it('does not create a second crop when saving an existing crop even if a variety name mock resolves', async () => {
    saveCropMock.mockReturnValue({
      id: 1,
      name: 'Karotte',
      variety: 'Nantaise',
      supplier: { id: 10, name: 'Bingenheimer' },
    } as Crop);
    saveFirstVarietyMock.mockReturnValueOnce({ name: 'Nova' });

    render(
      <MemoryRouter>
        <FocusManagerProvider><CommandProvider>
          <Crops />
        </CommandProvider></FocusManagerProvider>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: 'select-crop' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Kultur bearbeiten' }));
    fireEvent.click(await screen.findByRole('button', { name: 'submit-edit' }));

    await waitFor(() => expect(updateMock).toHaveBeenCalledTimes(1));
    expect(createMock).not.toHaveBeenCalled();
  });
});


it('preserves supplier seed statuses in save payloads and defaults legacy rows', () => {
  const payload = buildCropSavePayload({
    name: 'Carrot', supplier_data: [
      { supplier_id: 1, seed_status: 'conventional', seed_exemption_status: 'approved' },
      { supplier_id: 2 },
    ],
  } as Crop);
  expect(payload.supplier_data_input).toEqual([
    expect.objectContaining({ supplier_id: 1, seed_status: 'conventional', seed_exemption_status: 'approved' }),
    expect.objectContaining({ supplier_id: 2, seed_status: 'unknown', seed_exemption_status: 'unknown' }),
  ]);
});

it('omits supplier writes when the crop editor did not edit them', () => {
  const payload = buildCropSavePayload({ id: 9, name: 'Crop', variety: 'Early' });
  expect(payload).not.toHaveProperty('supplier_data_input');
  expect(payload).not.toHaveProperty('supplier_id');
});

it('keeps an explicit empty supplier list empty even with a legacy supplier reference', () => {
  const payload = buildCropSavePayload({ id: 9, name: 'Crop', supplier_data: [], supplier: { id: 2, name: 'Old' } });
  expect(payload.supplier_data_input).toEqual([]);
});

it('never echoes the seed-demand selection or the retired legacy supplier (#1999)', () => {
  const payload = buildCropSavePayload({
    id: 9, name: 'Crop', variety: 'Early', selected_seed_demand_supplier: 4,
    supplier: { id: 3, name: 'Legacy' }, supplier_data: [{ supplier_id: 4 }],
  } as Crop);
  const serialized = JSON.parse(JSON.stringify(payload));
  expect(serialized).not.toHaveProperty('selected_seed_demand_supplier');
  expect(serialized).not.toHaveProperty('supplier_id');
  expect(serialized).not.toHaveProperty('supplier_name');
  expect(serialized).not.toHaveProperty('supplier');
  expect(serialized.supplier_data_input).toEqual([expect.objectContaining({ supplier_id: 4 })]);
});
