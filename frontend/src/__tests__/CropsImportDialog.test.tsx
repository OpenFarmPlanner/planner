import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CropsImportDialog } from '../pages/CropsImportDialog';
import type { CropImportResult, CropImportState } from '../pages/useCropImportState';

const t = (key: string): string => key;

const buildState = (overrides: Partial<CropImportState>): CropImportState => ({
  previewCount: 1,
  validCount: 1,
  invalidEntries: [],
  payload: [{ name: 'Carrot' }],
  previewResults: [{ index: 0, status: 'create', import_data: { name: 'Carrot' } }],
  status: 'ready',
  previewError: null,
  result: null,
  ...overrides,
});

const buildResult = (overrides: Partial<CropImportResult>): CropImportResult => ({
  outcome: 'partial',
  error: null,
  savedSummary: '',
  details: '',
  failedEntries: [],
  confirmedRows: [],
  seedRateConstraints: null,
  ...overrides,
});

describe('CropsImportDialog', () => {
  it('does not report zero entries when preview failed before results were available', () => {
    render(<CropsImportDialog open importState={buildState({
      previewCount: 0, validCount: 0, previewResults: [], payload: [],
      status: 'preview_error', previewError: 'Body limit',
    })} hasImportableEntries={false} confirmUpdates={false} onConfirmUpdatesChange={vi.fn()}
    onClose={vi.fn()} onImportStart={vi.fn()} t={t} />);
    expect(screen.getByText('Body limit')).toBeVisible();
    expect(screen.queryByText('import.foundCount')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'import.start' })).toBeDisabled();
  });
  it('lists duplicates separately with source rows and the first-row policy', () => {
    const translate = (key: string, options?: Record<string, unknown>) => {
      if (key === 'import.duplicateRows') return `Duplicate rows (${options?.count})`;
      if (key === 'import.duplicateRow') return `Row ${options?.row} duplicates row ${options?.firstRow}`;
      return key;
    };
    render(
      <CropsImportDialog
        open
        importState={buildState({
          previewCount: 3,
          validCount: 3,
          previewResults: [
            { index: 0, status: 'create', import_data: { name: 'Carrot' } },
            { index: 1, status: 'duplicate', duplicate_of_index: 0,
              row_number: 12, duplicate_of_row_number: 5, import_data: { name: 'Carrot' } },
            { index: 2, status: 'duplicate', duplicate_of_index: 0, import_data: { name: 'Carrot' } },
          ],
        })}
        hasImportableEntries
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={translate}
      />,
    );
    expect(screen.getByText('import.newCrops (1)')).toBeInTheDocument();
    const section = screen.getByText('Duplicate rows (2)').parentElement!;
    expect(within(section).getAllByRole('listitem')).toHaveLength(2);
    expect(within(section).getByText('Row 12 duplicates row 5')).toBeInTheDocument();
    expect(within(section).getByText('Row 3 duplicates row 1')).toBeInTheDocument();
    expect(screen.getByText('import.duplicatePolicy')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('disables import start when entries are not importable', () => {
    render(
      <CropsImportDialog
        open
        importState={buildState({ validCount: 0, payload: [] })}
        hasImportableEntries={false}
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    expect(screen.getByRole('button', { name: 'import.start' })).toBeDisabled();
  });

  it('shows that the import is running and locks both buttons meanwhile', () => {
    render(
      <CropsImportDialog
        open
        importState={buildState({ status: 'applying' })}
        hasImportableEntries
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    expect(screen.getByRole('button', { name: 'import.importing' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'import.close' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'import.start' })).not.toBeInTheDocument();
    // The preview stays visible while the import runs.
    expect(screen.getByText('import.newCrops (1)')).toBeInTheDocument();
  });

  it('lets the user close a preview error and choose a corrected file', () => {
    const onClose = vi.fn();
    render(
      <CropsImportDialog
        open
        importState={buildState({ status: 'preview_error', previewError: 'import.errors.network' })}
        hasImportableEntries={false}
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={onClose}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('import.errors.network');
    expect(screen.getByRole('button', { name: 'import.start' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'import.close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('propagates update-confirmation checkbox changes', () => {
    const onConfirmUpdatesChange = vi.fn();

    render(
      <CropsImportDialog
        open
        importState={buildState({
          previewResults: [{
            index: 0,
            status: 'update_candidate',
            import_data: { name: 'Carrot' },
            diff: [{ field: 'notes', current: 'old', new: 'new' }],
          }],
        })}
        hasImportableEntries
        confirmUpdates={false}
        onConfirmUpdatesChange={onConfirmUpdatesChange}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox'));

    expect(onConfirmUpdatesChange).toHaveBeenCalledWith(true);
  });

  it('shows changed fields and values with their labels, not raw API values', () => {
    render(
      <CropsImportDialog
        open
        importState={buildState({
          previewResults: [{
            index: 0,
            status: 'update_candidate',
            import_data: { name: 'Buschbohne' },
            diff: [
              { field: 'nutrient_demand', current: 'medium', new: 'low' },
              { field: 'expected_yield', current: '1.30', new: 1.2 },
              { field: 'row_spacing_cm', current: 50, new: 40 },
            ],
          }],
        })}
        hasImportableEntries
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    expect(screen.getByText('Nährstoffbedarf: Mittelzehrer → Schwachzehrer')).toBeInTheDocument();
    expect(screen.getByText(/: 1,3 kg → 1,2 kg$/)).toBeInTheDocument();
    expect(screen.getByText(/\(cm\): 50 → 40$/)).toBeInTheDocument();
    expect(screen.queryByText(/nutrient_demand/)).not.toBeInTheDocument();
  });

  it('previews supplier offers, packages and the selection, and asks to recheck exemption notes (#2000)', () => {
    const north = 'Saatgut, Nord; "Bio"';
    render(
      <CropsImportDialog
        open
        importState={buildState({
          previewCount: 2,
          validCount: 2,
          previewResults: [
            { index: 0, status: 'create', import_data: {
              name: 'Karotte', selected_supplier_name: north, supplier_offers: [
                { supplier_name: north, seed_exemption_status: 'unknown', packages: [{}, {}] },
                { supplier_name: 'Sementes', seed_exemption_status: 'approved', packages: [{}] },
              ],
            } },
            { index: 1, status: 'update_candidate', import_data: { name: 'Bohne' }, diff: [
              { field: 'supplier_offer', action: 'add', supplier: 'Sementes', current: null,
                new: { supplier_name: 'Sementes', packages: [{}, {}] } },
              { field: 'supplier_offer', action: 'update', supplier: north, offer_field: 'seed_status',
                current: 'conventional', new: 'organic' },
              { field: 'supplier_offer', action: 'add_package', supplier: north, currency: 'EUR', current: null,
                new: { size_value: 100, size_unit: 'seeds', price: '4.0000' } },
              { field: 'supplier_offer', action: 'update_package', supplier: north, currency: 'EUR',
                current: { size_value: 10, size_unit: 'g', price: '2.5000' },
                new: { size_value: 10, size_unit: 'g', price: '0.0000' } },
              { field: 'selected_seed_demand_supplier', current: null, new: north },
            ] },
          ],
        })}
        hasImportableEntries
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    expect(screen.getByText('import.offers.exemptionRecheck')).toBeInTheDocument();
    expect(screen.getByText('Lieferantendaten: 2 · Packungsgrößen: 3')).toBeInTheDocument();
    expect(screen.getByText(`Für den Saatgutbedarf ausgewählt: ${north}`)).toBeInTheDocument();
    expect(screen.getByText('Neue Lieferantendaten von Sementes · Packungsgrößen: 2')).toBeInTheDocument();
    expect(screen.getByText(`Lieferantendaten von ${north}, Saatgutstatus: Konventionell → Bio`)).toBeInTheDocument();
    // Testing Library collapses the no-break space Intl puts before the currency code.
    expect(screen.getByText(`Lieferantendaten von ${north}: neue Packungsgröße 100 Korn zu 4,00 EUR`)).toBeInTheDocument();
    expect(screen.getByText(`Lieferantendaten von ${north}, Packungsgröße 10 g: 2,50 EUR → 0,00 EUR`)).toBeInTheDocument();
    expect(screen.getByText(`Für den Saatgutbedarf ausgewählt: kein Lieferant → ${north}`)).toBeInTheDocument();
  });

  it('does not ask to recheck exemption notes when every offer leaves them unknown', () => {
    render(<CropsImportDialog open importState={buildState({ previewResults: [{ index: 0, status: 'create',
      import_data: { name: 'Karotte', supplier_offers: [{ supplier_name: 'A', seed_exemption_status: 'unknown', packages: [] }] },
    }] })} hasImportableEntries confirmUpdates={false} onConfirmUpdatesChange={vi.fn()}
    onClose={vi.fn()} onImportStart={vi.fn()} t={t} />);
    expect(screen.queryByText('import.offers.exemptionRecheck')).not.toBeInTheDocument();
    expect(screen.getByText('Lieferantendaten: 1 · Packungsgrößen: 0')).toBeInTheDocument();
  });

  it('names the rejected field and value instead of the raw validation payload', () => {
    render(
      <CropsImportDialog
        open
        importState={buildState({
          status: 'finished',
          result: buildResult({ failedEntries: [
            {
              index: 0,
              name: 'Brokkoli',
              error: { nutrient_demand: ['"Sehr hoch" is not a valid choice.'] },
              importData: { name: 'Brokkoli', nutrient_demand: 'Sehr hoch' },
            },
            { index: 1, name: 'Senf', error: 'Unexpected failure' },
          ] }),
        })}
        hasImportableEntries={false}
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    expect(screen.getByText('Nährstoffbedarf: „Sehr hoch“ ist kein gültiger Wert')).toBeInTheDocument();
    expect(screen.getByText('Dieser Eintrag konnte nicht gespeichert werden.')).toBeInTheDocument();
    expect(screen.queryByText(/is not a valid choice/)).not.toBeInTheDocument();
  });

  it('offers only "close" once the import has a result, with the result above the list', async () => {
    render(
      <CropsImportDialog
        open
        importState={buildState({
          status: 'finished',
          result: buildResult({
            error: 'import.errors.someFailures',
            savedSummary: 'import.created',
            confirmedRows: [2, 3, 5],
            failedEntries: [{ index: 0, name: 'Senf', error: 'boom' }],
          }),
        })}
        hasImportableEntries
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    expect(screen.queryByRole('button', { name: 'import.start' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'import.close' })).toBeEnabled();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('import.errors.someFailures');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(screen.getByRole('status')).toHaveTextContent('import.created');
    const list = screen.getByText('import.incompleteEntries', { exact: false });
    expect(alert.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText('import.newCrops', { exact: false })).not.toBeInTheDocument();
  });

  it.each([
    ['unknown', 'import.errors.unconfirmed'],
    ['complete', 'import.errors.refresh'],
  ] as const)('finishes a %s result with no confirmed rows or row details', async (outcome, error) => {
    const onClose = vi.fn();
    render(<CropsImportDialog
      open
      importState={buildState({ status: 'finished', result: buildResult({ outcome, error }) })}
      hasImportableEntries={false}
      confirmUpdates={false}
      onConfirmUpdatesChange={vi.fn()}
      onClose={onClose}
      onImportStart={vi.fn()}
      t={t}
    />);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(error);
    await waitFor(() => expect(alert).toHaveFocus());
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'import.start' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'import.close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('explains a fractional seeds-per-plant value with the crop form\'s rule', () => {
    render(
      <CropsImportDialog
        open
        importState={buildState({
          status: 'finished',
          result: buildResult({
            failedEntries: [{
              index: 0,
              name: 'Gurke',
              error: { seed_rate_pre_cultivation_value: ['Seed rate value must be a whole number for this unit.'] },
              importData: { name: 'Gurke', seed_rate_pre_cultivation_value: 1.2, seed_rate_pre_cultivation_unit: 'seeds_per_plant' },
            }],
            seedRateConstraints: { seeds_per_plant: { value_type: 'integer', step: 1, minimum: 1 } },
          }),
        })}
        hasImportableEntries={false}
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    expect(screen.getByText('Pflanzung: Menge: Die Menge muss für diese Einheit eine ganze Zahl sein.')).toBeInTheDocument();
  });

  it('shows a color change as swatches next to the codes', () => {
    render(
      <CropsImportDialog
        open
        importState={buildState({
          previewResults: [{
            index: 0,
            status: 'update_candidate',
            import_data: { name: 'Tomate' },
            diff: [{ field: 'display_color', current: '#b91c1c', new: 'rot' }],
          }],
        })}
        hasImportableEntries
        confirmUpdates={false}
        onConfirmUpdatesChange={vi.fn()}
        onClose={vi.fn()}
        onImportStart={vi.fn()}
        t={t}
      />,
    );

    const line = screen.getByText(/Anzeigefarbe:/);
    expect(line).toHaveTextContent('Anzeigefarbe: #b91c1c → rot');
    const swatches = line.querySelectorAll('[aria-hidden="true"]');
    // Only the valid code gets a swatch; "rot" is shown as text alone.
    expect(swatches).toHaveLength(1);
    expect(swatches[0]).toHaveStyle({ backgroundColor: '#b91c1c' });
  });
});

it.each([
  ['de', 'Mitte April bis Ende April'],
  ['en', 'mid April to late April'],
  ['fr', 'mi-avril à fin avril'],
  ['es', 'mediados de abril a finales de abril'],
])('previews parsed shorthand in long form in %s', async (language, expected) => {
  const { default: i18n } = await import('../i18n/config');
  const originalLanguage = i18n.language;
  await i18n.changeLanguage(language);
  try {
    render(<CropsImportDialog
      open
      importState={buildState({ previewResults: [{ index: 0, status: 'create', import_data: {
        name: 'Carrot',
        timing_windows: [{ kind: 'direct_sowing', unit: 'decade', start_month: 4,
          start_decade: 'mid', end_month: 4, end_decade: 'late' }],
      } }] })}
      hasImportableEntries
      confirmUpdates={false}
      onConfirmUpdatesChange={vi.fn()}
      onClose={vi.fn()}
      onImportStart={vi.fn()}
      t={i18n.getFixedT(language, 'crops')}
    />);
    expect(screen.getByText(expected, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText('04b-04c')).not.toBeInTheDocument();
  } finally {
    await i18n.changeLanguage(originalLanguage);
  }
});
