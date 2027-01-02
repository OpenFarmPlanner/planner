import { useState } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Crop, CropSupplierData, CropSupplierDataInput } from '../api/types';
import { CropSupplierDataSection } from '../crops/CropSupplierDataSection';
import { SupplierOffersSection } from '../crops/sections/SupplierOffersSection';
import { useSupplierOfferEntries } from '../crops/supplierOfferEntries';

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
const suppliers = vi.hoisted(() => [{ id: 1, name: 'First supplier' }, { id: 2, name: 'Second supplier' }, { id: 3, name: 'Third supplier' }]);
vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    cropAPI: { ...actual.cropAPI, get: api.get, updateSupplierData: api.patch,
      seedRateConstraints: vi.fn().mockResolvedValue({ data: { units: {} } }) },
    supplierAPI: { ...actual.supplierAPI, listAll: vi.fn().mockResolvedValue({ results: suppliers }) },
    plantFamilyAPI: { ...actual.plantFamilyAPI, list: vi.fn().mockResolvedValue({ data: [] }) },
  };
});

const initial: Crop = {
  id: 8, name: 'Carrot', notes: 'Keep crop notes',
  supplier_data: [
    { id: 71, supplier: suppliers[0], supplier_product_name: 'First article', packaging_sizes: [{ size_value: 25, size_unit: 'g' }], seed_status: 'organic' },
    { id: 72, supplier: suppliers[1], supplier_product_name: 'Second article', packaging_sizes: [{ size_value: 250, size_unit: 'seeds' }], price: 3.5, notes: 'Keep offer notes' },
  ],
};
let server: Crop;
function Harness({ crop = initial }: { crop?: Crop }) {
  const [current, setCurrent] = useState(crop);
  return <CropSupplierDataSection crop={current} crops={[current]} onSaved={setCurrent} />;
}
async function openSupplierAction(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Weitere Aktionen — First supplier' }));
  fireEvent.click(await screen.findByRole('menuitem', { name }));
}
async function editFirst() {
  await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
  const dialog = screen.getByRole('dialog');
  await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));
  fireEvent.change(within(dialog).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }), { target: { value: 'Updated article' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
  return dialog;
}

describe('CropSupplierDataSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    server = structuredClone(initial);
    api.get.mockImplementation(async () => ({ data: structuredClone(server) }));
    api.patch.mockImplementation(async (_id: number, rows: CropSupplierDataInput[]) => {
      server = { ...server, supplier_data: rows.map((row, index) => ({ ...row, id: row.id ?? 90 + index,
        supplier: suppliers.find((supplier) => supplier.id === row.supplier_id) })) };
      return { data: server };
    });
  });

  it('opens the linked offer, preserves the other offer and consumes the request on save', async () => {
    const onClose = vi.fn();
    render(<CropSupplierDataSection crop={initial} crops={[initial]} requestedOffer="72" onCloseOffer={onClose} />);
    const dialog = await screen.findByRole('dialog');
    const name = within(dialog).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' });
    expect(name).toHaveValue('Second article');
    fireEvent.change(name, { target: { value: 'Updated second article' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(api.patch).toHaveBeenCalledWith(8, [
      expect.objectContaining({ id: 71, supplier_id: 1, supplier_product_name: 'First article' }),
      expect.objectContaining({ id: 72, supplier_id: 2, supplier_product_name: 'Updated second article' }),
    ]);
  });

  it('treats a deleted offer as unavailable without opening another editor', () => {
    render(<CropSupplierDataSection crop={initial} crops={[initial]} requestedOffer="99" />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.patch).not.toHaveBeenCalled();
  });

  it('shows an empty state and adds an offer through the focused supplier dialog', async () => {
    server = { ...initial, supplier_data: [] };
    render(<Harness crop={server} />);
    expect(screen.getByText('Noch keine kulturspezifischen Lieferanteninformationen vorhanden.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Lieferant zuordnen' }));
    const dialog = screen.getByRole('dialog', { name: 'Lieferanten & Packungsgrößen' });
    expect(dialog).toHaveAccessibleDescription('Carrot');
    fireEvent.mouseDown(await within(dialog).findByRole('combobox', { name: 'Saatgutlieferant' }));
    fireEvent.click(await screen.findByRole('option', { name: 'First supplier' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }), { target: { value: 'New article' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    expect(await screen.findByText('New article')).toBeInTheDocument();
    expect(api.patch).toHaveBeenCalledWith(8, [expect.objectContaining({ supplier_id: 1, supplier_product_name: 'New article' })]);
    expect(server.notes).toBe('Keep crop notes');
  });

  it('merges an edited offer into the latest collection without changing other offers', async () => {
    render(<Harness />);
    server.supplier_data!.push({ id: 73, supplier: suppliers[2], supplier_product_name: 'Added elsewhere', notes: 'Concurrent note', packaging_sizes: [{ size_value: 10, size_unit: 'g' }] });
    const dialog = await editFirst();
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const rows = api.patch.mock.calls[0][1];
    expect(rows).toHaveLength(3);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 71, supplier_product_name: 'Updated article', packaging_sizes: [{ size_value: 25, size_unit: 'g' }], seed_status: 'organic' }),
      expect.objectContaining({ id: 72, supplier_product_name: 'Second article', price: 3.5, notes: 'Keep offer notes' }),
      expect.objectContaining({ id: 73, notes: 'Concurrent note' }),
    ]));
    expect(screen.getByText('Added elsewhere')).toBeInTheDocument();
  });

  it('assigns another supplier in the editor and merges both offers into the latest collection', async () => {
    render(<Harness />);
    await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }), { target: { value: 'Updated article' } });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiteren Lieferanten zuordnen' }));
    const [first, added] = within(dialog).getAllByTestId('crop-supplier-data-row');
    expect(within(first).getByRole('button', { name: /^First supplier/ })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.mouseDown(within(added).getByRole('combobox', { name: 'Saatgutlieferant' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Third supplier' }));
    fireEvent.click(within(added).getByRole('button', { name: 'Packungsgröße hinzufügen' }));
    fireEvent.change(within(added).getByRole('textbox', { name: 'Menge' }), { target: { value: '50' } });
    expect(within(added).getByRole('heading', { level: 3 })).toHaveTextContent('Third supplier1 Packungsgröße');

    // The collapsed entry kept its draft.
    fireEvent.click(within(first).getByRole('button', { name: /^First supplier/ }));
    expect(within(first).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' })).toHaveValue('Updated article');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    const rows = api.patch.mock.calls[0][1];
    expect(rows).toHaveLength(3);
    expect(rows).toEqual([
      expect.objectContaining({ id: 72, supplier_product_name: 'Second article', notes: 'Keep offer notes' }),
      expect.objectContaining({ id: 71, supplier_product_name: 'Updated article' }),
      expect.objectContaining({ supplier_id: 3, packaging_sizes: [expect.objectContaining({ size_value: 50, size_unit: 'g' })] }),
    ]);
  });

  it('removes only the edited supplier data from its entry header', async () => {
    render(<Harness />);
    await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
    const dialog = screen.getByRole('dialog');
    await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Lieferantendaten entfernen: First supplier' }));
    expect(within(dialog).queryByTestId('crop-supplier-data-row')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Lieferant zuordnen' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(api.patch).toHaveBeenCalledWith(8, [expect.objectContaining({ id: 72, supplier_id: 2, notes: 'Keep offer notes' })]);
    expect(screen.queryByText('First article')).not.toBeInTheDocument();
  });

  it('offers no remove action on a new offer draft but lets an additional draft be discarded', async () => {
    render(<CropSupplierDataSection crop={initial} crops={[initial]} requestedOffer="new" onCloseOffer={vi.fn()} />);
    const dialog = await screen.findByRole('dialog');
    const [draft] = within(dialog).getAllByTestId('crop-supplier-data-row');
    expect(within(draft).getAllByRole('button')).toHaveLength(1);

    fireEvent.click(within(dialog).getByRole('button', { name: 'Weiteren Lieferanten zuordnen' }));
    const discard = within(dialog).getByRole('button', { name: 'Eintrag verwerfen: Kein Lieferant ausgewählt' });
    fireEvent.click(discard);
    expect(within(dialog).getAllByTestId('crop-supplier-data-row')).toHaveLength(1);
  });

  it('preserves a failed edit and lets the user retry', async () => {
    api.patch.mockRejectedValueOnce(new Error('offline'));
    render(<Harness />);
    const dialog = await editFirst();
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' })).toHaveValue('Updated article');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  });

  it.each(['changed', 'removed'])('does not overwrite an offer %s elsewhere', async (change) => {
    render(<Harness />);
    if (change === 'removed') server.supplier_data = server.supplier_data!.slice(1);
    else server.supplier_data![0].notes = 'A newer edit';
    const dialog = await editFirst();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Dieses Angebot wurde inzwischen geändert oder entfernt. Lade die Kultur neu und versuche es erneut.');
    expect(api.patch).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' })).toHaveValue('Updated article');
  });

  it('confirms deletion, retains the offer on failure and preserves the remaining offer on retry', async () => {
    api.patch.mockRejectedValueOnce(new Error('offline'));
    render(<Harness />);
    await openSupplierAction('Lieferantendaten löschen: First supplier');
    const dialog = screen.getByRole('dialog');
    expect(api.patch).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'Abbrechen' })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Löschen' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText('First article')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Löschen' }));
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
    expect(screen.queryByText('First article')).not.toBeInTheDocument();
    expect(api.patch).toHaveBeenLastCalledWith(8, [expect.objectContaining({ id: 72, supplier_id: 2, notes: 'Keep offer notes' })]);
  });

  it('lists the seed-demand selection first and ignores the retired legacy supplier (#1999)', () => {
    const offerOrder = () => screen.getAllByRole('button', { name: /^Weitere Aktionen — / })
      .map((button) => button.getAttribute('aria-label'));
    const { unmount } = render(<Harness crop={{ ...initial, supplier: suppliers[0], selected_seed_demand_supplier: 2 }} />);
    expect(offerOrder()).toEqual(['Weitere Aktionen — Second supplier', 'Weitere Aktionen — First supplier']);
    unmount();
    render(<Harness crop={{ ...initial, supplier: suppliers[1], selected_seed_demand_supplier: null }} />);
    expect(offerOrder()).toEqual(['Weitere Aktionen — First supplier', 'Weitere Aktionen — Second supplier']);
  });

  it('keeps the offer product, package units, price and notes visible within its own row', () => {
    render(<Harness />);
    const row = screen.getAllByRole('listitem').find(item => item.textContent?.includes('Second supplier'))!;
    expect(within(row).getByText('Second article')).toBeVisible();
    expect(within(row).getByText('250 Korn')).toBeVisible();
    expect(within(row).queryByText('Preis (Altdaten)')).not.toBeInTheDocument();
    expect(within(row).queryByText('3,5')).not.toBeInTheDocument();
    expect(within(row).getByText('Keep offer notes')).toBeVisible();
  });

  describe('package sizes and prices list', () => {
    const offer = (partial: Partial<NonNullable<Crop['supplier_data']>[number]>): Crop => ({
      id: 8, name: 'Carrot',
      supplier_data: [{ id: 71, supplier: suppliers[0], package_currency: 'EUR', ...partial }],
    });

    it('renders one row per package with its own price, zero and missing prices distinct', () => {
      render(<Harness crop={offer({ packaging_sizes: [
        { size_value: 100, size_unit: 'seeds', price: 4 },
        { size_value: 25, size_unit: 'g', price: 0 },
        { size_value: 500, size_unit: 'seeds', price: null },
      ] })} />);
      const rows = within(screen.getByRole('list', { name: 'Verpackungsgrößen und Preise' })).getAllByRole('listitem');
      expect(rows).toHaveLength(3);
      expect(rows[0]).toHaveTextContent(/^100 Korn4,00\sEUR$/);
      expect(rows[2]).toHaveTextContent(/^25 g0,00\sEUR$/);
      expect(within(rows[2]).queryByText('–')).not.toBeInTheDocument();
      expect(within(rows[1]).getByText('–')).toHaveAttribute('aria-hidden', 'true');
      expect(within(rows[1]).getByText('Kein Preis angegeben')).toBeInTheDocument();
    });

    it('keeps ten or more packages visible without a collapse or scroll region', () => {
      const sizes = Array.from({ length: 12 }, (_, index) => ({ size_value: index + 1, size_unit: 'g' as const, price: index }));
      render(<Harness crop={offer({ packaging_sizes: sizes })} />);
      const list = screen.getByRole('list', { name: 'Verpackungsgrößen und Preise' });
      expect(within(list).getAllByRole('listitem')).toHaveLength(12);
      expect(list).toBeVisible();
      expect(screen.queryByRole('button', { name: /ausklappen|einklappen/i })).not.toBeInTheDocument();
      expect(getComputedStyle(list).overflow).not.toMatch(/auto|scroll/);
    });

    it('right-aligns prices and keeps a size and its price on one line', () => {
      render(<Harness crop={offer({ packaging_sizes: [{ size_value: 2500, size_unit: 'seeds', price: 4.5 }] })} />);
      const row = within(screen.getByRole('list', { name: 'Verpackungsgrößen und Preise' })).getByRole('listitem');
      expect(getComputedStyle(row).justifyContent).toBe('space-between');
      expect(getComputedStyle(row).flexWrap).toBe('nowrap');
      expect(getComputedStyle(within(row).getByText('2.500 Korn')).whiteSpace).toBe('nowrap');
      const price = within(row).getByText(/4,50/);
      expect(getComputedStyle(price).whiteSpace).toBe('nowrap');
      expect(getComputedStyle(price).textAlign).toBe('right');
    });

    it('lists seeds before grams, each ascending, without changing the stored order', () => {
      const packaging_sizes = [
        { size_value: 2500, size_unit: 'seeds' as const, price: 5 },
        { size_value: 10, size_unit: 'g' as const, price: 3 },
        { size_value: 10, size_unit: 'seeds' as const, price: 1 },
        { size_value: 1000, size_unit: 'seeds' as const, price: 4 },
        { size_value: 2, size_unit: 'g' as const, price: 2 },
      ];
      render(<Harness crop={offer({ packaging_sizes })} />);
      const rows = within(screen.getByRole('list', { name: 'Verpackungsgrößen und Preise' })).getAllByRole('listitem');
      expect(rows.map(row => row.textContent?.split(/\d,\d\d/)[0])).toEqual(
        ['10 Korn', '1.000 Korn', '2.500 Korn', '2 g', '10 g'],
      );
      expect(packaging_sizes.map(pkg => pkg.size_value)).toEqual([2500, 10, 10, 1000, 2]);
    });

    it('shows the product name before the package list and no legacy amount', () => {
      render(<Harness crop={offer({ supplier_product_name: 'Nantes', price: 3.5,
        packaging_sizes: [{ size_value: 25, size_unit: 'g', price: 4 }] })} />);
      const name = screen.getByText('Nantes');
      const list = screen.getByRole('list', { name: 'Verpackungsgrößen und Preise' });
      expect(name.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(screen.queryByText('Preis (Altdaten)')).not.toBeInTheDocument();
      expect(screen.queryByText('3,5')).not.toBeInTheDocument();
    });

    it('keeps an offer with only a legacy amount listed by its supplier without package rows', () => {
      render(<Harness crop={offer({ package_currency: undefined, price: 3.5 })} />);
      expect(screen.getByText('First supplier')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Weitere Aktionen — First supplier' })).toBeVisible();
      expect(screen.queryByRole('list', { name: 'Verpackungsgrößen und Preise' })).not.toBeInTheDocument();
      expect(screen.queryByText('3,5')).not.toBeInTheDocument();
    });

    it('renders no package list for an offer without usable packages', () => {
      render(<Harness crop={offer({ packaging_sizes: [{ size_value: 0, size_unit: 'g' }] })} />);
      expect(screen.queryByRole('list', { name: 'Verpackungsgrößen und Preise' })).not.toBeInTheDocument();
    });
  });

  describe('offer editor inline validation (#2805)', () => {
    const qaCrop: Crop = {
      id: 8,
      name: 'Rote Bete',
      variety: 'Robuschka',
      supplier_data: [{
        id: 71,
        supplier: suppliers[0],
        package_currency: 'EUR',
        packaging_sizes: [
          { size_value: 10, size_unit: 'g', price: '3.5000' },
          { size_value: 50, size_unit: 'g', price: null },
        ],
      }],
    };

    async function openQaEditor() {
      server = structuredClone(qaCrop);
      render(<Harness crop={server} />);
      await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
      const dialog = screen.getByRole('dialog');
      await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));
      return dialog;
    }

    it('blocks germination rate outside 0-100 at Keimrate and saves after correction', async () => {
      const dialog = await openQaEditor();
      const germinationInput = within(dialog).getByRole('textbox', { name: 'Keimrate (%)' });

      fireEvent.change(germinationInput, { target: { value: '120' } });
      expect(germinationInput).toHaveAttribute('aria-invalid', 'true');
      expect(germinationInput).toHaveAccessibleDescription('Keimrate muss zwischen 0 und 100 liegen');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      expect(api.patch).not.toHaveBeenCalled();
      expect(dialog).toBeInTheDocument();
      expect(germinationInput).toHaveFocus();

      fireEvent.change(germinationInput, { target: { value: '85' } });
      expect(germinationInput).not.toHaveAttribute('aria-invalid', 'true');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({ id: 71, germination_rate: 85 }),
      ]);
    });

    it('blocks cleared package amount on a priced package at Menge and saves after correction', async () => {
      const dialog = await openQaEditor();
      const amounts = within(dialog).getAllByRole('textbox', { name: 'Menge' });

      fireEvent.change(amounts[0], { target: { value: '' } });
      fireEvent.blur(amounts[0]);
      expect(amounts[0]).toHaveValue('');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      expect(api.patch).not.toHaveBeenCalled();
      expect(dialog).toBeInTheDocument();
      expect(amounts[0]).toHaveAttribute('aria-invalid', 'true');
      expect(amounts[0]).toHaveAccessibleDescription('Die Menge muss größer als 0 sein.');
      expect(amounts[0]).toHaveFocus();

      fireEvent.change(amounts[0], { target: { value: '2,25' } });
      expect(amounts[0]).not.toHaveAttribute('aria-invalid', 'true');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({
          id: 71,
          packaging_sizes: [
            expect.objectContaining({ size_value: 2.25, size_unit: 'g', price: '3.5000' }),
            expect.objectContaining({ size_value: 50, size_unit: 'g', price: null }),
          ],
        }),
      ]);
    });

    it('never saves a size-0 package when clearing Menge on an unpriced package', async () => {
      const dialog = await openQaEditor();
      const amounts = within(dialog).getAllByRole('textbox', { name: 'Menge' });

      fireEvent.change(amounts[1], { target: { value: '' } });
      fireEvent.blur(amounts[1]);
      expect(amounts[1]).toHaveValue('');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      expect(api.patch).not.toHaveBeenCalled();
      expect(dialog).toBeInTheDocument();
      expect(amounts[1]).toHaveAttribute('aria-invalid', 'true');
      expect(amounts[1]).toHaveAccessibleDescription('Die Menge muss größer als 0 sein.');
      expect(amounts[1]).toHaveFocus();

      // Removing the incomplete row saves cleanly without any size-0 package.
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'Packungsgröße entfernen' })[1]);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({
          id: 71,
          packaging_sizes: [expect.objectContaining({ size_value: 10, size_unit: 'g', price: '3.5000' })],
        }),
      ]);
    });

    it('blocks oversized, negative, and over-precision package prices and keeps 1,999 unrounded', async () => {
      const dialog = await openQaEditor();
      const prices = within(dialog).getAllByRole('textbox', { name: 'Packungspreis' });

      fireEvent.change(prices[0], { target: { value: '123456789012' } });
      expect(prices[0]).toHaveAttribute('aria-invalid', 'true');
      expect(prices[0]).toHaveAccessibleDescription('Diese Zahl ist zu groß.');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      expect(api.patch).not.toHaveBeenCalled();
      expect(dialog).toBeInTheDocument();
      expect(prices[0]).toHaveFocus();

      fireEvent.change(prices[0], { target: { value: '-1' } });
      expect(prices[0]).toHaveAttribute('aria-invalid', 'true');
      expect(prices[0]).toHaveAccessibleDescription('Gib einen Wert ab 0 ein.');

      fireEvent.change(prices[0], { target: { value: '1,99995' } });
      fireEvent.blur(prices[0]);
      expect(prices[0]).toHaveValue('1,99995');
      expect(prices[0]).toHaveAttribute('aria-invalid', 'true');
      expect(prices[0]).toHaveAccessibleDescription('Gib höchstens 4 Nachkommastellen ein.');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      expect(api.patch).not.toHaveBeenCalled();

      fireEvent.change(prices[0], { target: { value: '1,999' } });
      fireEvent.blur(prices[0]);
      expect(prices[0]).toHaveValue('1,999');
      expect(prices[0]).not.toHaveAttribute('aria-invalid', 'true');

      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({
          id: 71,
          packaging_sizes: [
            expect.objectContaining({ size_value: 10, size_unit: 'g', price: 1.999 }),
            expect.objectContaining({ size_value: 50, size_unit: 'g', price: null }),
          ],
        }),
      ]);
    });
  });

  describe('offer entry errors (#3342)', () => {
    function Entries({ row }: { row: CropSupplierData }) {
      const [rows, setRows] = useState([row]);
      const entries = useSupplierOfferEntries(rows.length);
      return <SupplierOffersSection rows={rows} onRowsChange={setRows} entries={entries} supplierOptions={suppliers}
        showIssues onCreateSupplier={vi.fn()} registerCreateSupplierButton={vi.fn()} />;
    }

    it('describes the supplier field with the missing-supplier error until a supplier is chosen', async () => {
      render(<Entries row={{ supplier_product_name: 'Unassigned article' }} />);
      const supplierField = screen.getByRole('combobox', { name: 'Saatgutlieferant' });
      expect(supplierField).toHaveAccessibleDescription('Saatgutlieferant ist erforderlich');

      fireEvent.mouseDown(supplierField);
      fireEvent.click(await screen.findByRole('option', { name: 'Third supplier' }));
      await waitFor(() => expect(screen.getByRole('combobox', { name: 'Saatgutlieferant' }))
        .toHaveTextContent('Third supplier'));
      expect(screen.getByRole('combobox', { name: 'Saatgutlieferant' })).not.toHaveAccessibleDescription();
    });

    it('describes the germination rate with its error', () => {
      render(<Entries row={{ supplier: suppliers[0], germination_rate: 120 }} />);
      const germination = screen.getByRole('textbox', { name: 'Keimrate (%)' });
      expect(germination).toHaveAccessibleDescription('Keimrate muss zwischen 0 und 100 liegen');
      fireEvent.change(germination, { target: { value: '90' } });
      expect(germination).not.toHaveAccessibleDescription();
    });
  });

  describe('choosing a supplier that already has an offer (#3340)', () => {
    const editExisting = 'Vorhandene Daten bearbeiten';
    const supplierField = (entry: HTMLElement) => within(entry).getByRole('combobox', { name: 'Saatgutlieferant' });
    const article = (entry: HTMLElement) => within(entry).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' });
    const typeArticle = (entry: HTMLElement, value: string) => fireEvent.change(article(entry), { target: { value } });
    const entriesOf = (dialog: HTMLElement) => within(dialog).getAllByTestId('crop-supplier-data-row');
    const save = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
    const cancel = (dialog: HTMLElement) => fireEvent.click(within(dialog).getByRole('button', { name: 'Abbrechen' }));
    const discardPrompt = () => screen.queryByRole('dialog', { name: 'Änderungen verwerfen?' });

    async function choose(entry: HTMLElement, name: string) {
      fireEvent.mouseDown(await within(entry).findByRole('combobox', { name: 'Saatgutlieferant' }));
      fireEvent.click(await screen.findByRole('option', { name }));
      await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    }

    async function openNewOffer() {
      fireEvent.click(screen.getByRole('button', { name: 'Lieferant zuordnen' }));
      const dialog = screen.getByRole('dialog');
      await within(dialog).findByRole('combobox', { name: 'Saatgutlieferant' });
      return { dialog, entry: entriesOf(dialog)[0] };
    }

    async function openFirstOffer() {
      await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
      const dialog = screen.getByRole('dialog');
      await waitFor(() => expect(supplierField(entriesOf(dialog)[0])).toHaveTextContent('First supplier'));
      return { dialog, entry: entriesOf(dialog)[0] };
    }

    it('opens the existing offer in an empty new entry and closes without asking or writing', async () => {
      render(<Harness />);
      const { dialog, entry } = await openNewOffer();
      await choose(entry, 'First supplier');

      expect(article(entry)).toHaveValue('First article');
      await waitFor(() => expect(supplierField(entry)).toHaveFocus());
      expect(supplierField(entry)).toHaveAccessibleDescription('Vorhandene Daten von First supplier geöffnet');
      expect(within(dialog).getByRole('status')).toHaveTextContent('Vorhandene Daten von First supplier geöffnet');
      expect(within(dialog).queryByText('Ungespeicherte Änderungen')).not.toBeInTheDocument();

      cancel(dialog);
      expect(discardPrompt()).not.toBeInTheDocument();
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.get).not.toHaveBeenCalled();
      expect(api.patch).not.toHaveBeenCalled();
    });

    it('closes without writing when an opened offer is saved unchanged', async () => {
      render(<Harness />);
      const { dialog, entry } = await openNewOffer();
      await choose(entry, 'Second supplier');
      save(dialog);
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).not.toHaveBeenCalled();
    });

    it('saves changes to the opened offer under its own id', async () => {
      render(<Harness />);
      const { dialog, entry } = await openNewOffer();
      await choose(entry, 'Second supplier');
      typeArticle(entry, 'Changed article');
      expect(supplierField(entry)).not.toHaveAccessibleDescription();
      save(dialog);
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({ id: 71, supplier_id: 1, supplier_product_name: 'First article' }),
        expect.objectContaining({ id: 72, supplier_id: 2, supplier_product_name: 'Changed article' }),
      ]);
    });

    it('leads a wrong pick back to a new entry and leaves the opened offer with its supplier', async () => {
      render(<Harness />);
      const { dialog, entry } = await openNewOffer();
      await choose(entry, 'First supplier');
      await choose(entry, 'Second supplier');
      expect(article(entry)).toHaveValue('Second article');
      await choose(entry, 'Third supplier');
      expect(article(entry)).toHaveValue('');
      typeArticle(entry, 'Third article');
      save(dialog);
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      const rows = api.patch.mock.calls[0][1];
      expect(rows).toHaveLength(3);
      expect(rows).toEqual([
        expect.objectContaining({ id: 71, supplier_id: 1, supplier_product_name: 'First article' }),
        expect.objectContaining({ id: 72, supplier_id: 2, supplier_product_name: 'Second article' }),
        expect.objectContaining({ supplier_id: 3, supplier_product_name: 'Third article' }),
      ]);
      expect(rows[2].id).toBeUndefined();
    });

    it('keeps the input of a new entry and opens the existing offer only after the confirmation', async () => {
      render(<Harness />);
      const { dialog, entry } = await openNewOffer();
      await choose(entry, 'Third supplier');
      typeArticle(entry, 'Entered article');
      await choose(entry, 'First supplier');
      expect(article(entry)).toHaveValue('Entered article');
      save(dialog);
      expect(api.get).not.toHaveBeenCalled();

      const button = await within(entry).findByRole('button', { name: editExisting });
      fireEvent.click(button);
      fireEvent.click(within(discardPrompt()!).getByRole('button', { name: 'Weiter bearbeiten' }));
      await waitFor(() => expect(discardPrompt()).not.toBeInTheDocument());
      expect(article(entry)).toHaveValue('Entered article');

      fireEvent.click(button);
      fireEvent.click(within(discardPrompt()!).getByRole('button', { name: 'Verwerfen' }));
      await waitFor(() => expect(article(entry)).toHaveValue('First article'));
      await waitFor(() => expect(discardPrompt()).not.toBeInTheDocument());
      await waitFor(() => expect(supplierField(entry)).toHaveFocus());
      cancel(dialog);
      expect(discardPrompt()).not.toBeInTheDocument();
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).not.toHaveBeenCalled();
    });

    it('offers the other offer when an existing one is moved to its supplier, and keeps both', async () => {
      render(<Harness />);
      const { dialog, entry } = await openFirstOffer();
      await choose(entry, 'Second supplier');
      expect(article(entry)).toHaveValue('First article');
      save(dialog);
      fireEvent.click(await within(entry).findByRole('button', { name: editExisting }));
      fireEvent.click(within(discardPrompt()!).getByRole('button', { name: 'Verwerfen' }));
      await waitFor(() => expect(article(entry)).toHaveValue('Second article'));
      await waitFor(() => expect(discardPrompt()).not.toBeInTheDocument());

      typeArticle(entry, 'Changed article');
      save(dialog);
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({ id: 71, supplier_id: 1, supplier_product_name: 'First article' }),
        expect.objectContaining({ id: 72, supplier_id: 2, supplier_product_name: 'Changed article' }),
      ]);
    });

    it('opens the existing offer in an added entry and keeps the other entries', async () => {
      render(<Harness />);
      const { dialog, entry } = await openFirstOffer();
      typeArticle(entry, 'Updated article');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Weiteren Lieferanten zuordnen' }));
      const added = entriesOf(dialog)[1];
      await choose(added, 'Second supplier');
      expect(article(added)).toHaveValue('Second article');
      save(dialog);
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({ id: 71, supplier_product_name: 'Updated article' }),
        expect.objectContaining({ id: 72, supplier_product_name: 'Second article' }),
      ]);
    });

    it('expands the entry that already shows the offer and removes the empty one', async () => {
      render(<Harness />);
      const { dialog, entry } = await openFirstOffer();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Weiteren Lieferanten zuordnen' }));
      await choose(entriesOf(dialog)[1], 'First supplier');

      expect(entriesOf(dialog)).toHaveLength(1);
      expect(within(entry).getByRole('button', { name: /^First supplier/ })).toHaveAttribute('aria-expanded', 'true');
      await waitFor(() => expect(supplierField(entry)).toHaveFocus());
      cancel(dialog);
      expect(discardPrompt()).not.toBeInTheDocument();
    });

    it('asks before an added entry with input gives way to the open offer', async () => {
      render(<Harness />);
      const { dialog, entry } = await openFirstOffer();
      typeArticle(entry, 'Updated article');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Weiteren Lieferanten zuordnen' }));
      const added = entriesOf(dialog)[1];
      await choose(added, 'Third supplier');
      typeArticle(added, 'Entered article');
      await choose(added, 'First supplier');
      save(dialog);
      fireEvent.click(await within(added).findByRole('button', { name: editExisting }));
      fireEvent.click(within(discardPrompt()!).getByRole('button', { name: 'Verwerfen' }));
      await waitFor(() => expect(discardPrompt()).not.toBeInTheDocument());
      expect(entriesOf(dialog)).toHaveLength(1);
      expect(article(entry)).toHaveValue('Updated article');
      await waitFor(() => expect(supplierField(entry)).toHaveFocus());
    });

    it('opens an offer added elsewhere from the read on saving and shows it after closing', async () => {
      render(<Harness />);
      const { dialog, entry } = await openNewOffer();
      server.supplier_data!.push({ id: 73, supplier: suppliers[2], supplier_product_name: 'Added elsewhere' });
      await choose(entry, 'Third supplier');
      typeArticle(entry, '');
      save(dialog);
      fireEvent.click(await within(entry).findByRole('button', { name: editExisting }));

      expect(discardPrompt()).not.toBeInTheDocument();
      expect(article(entry)).toHaveValue('Added elsewhere');
      cancel(dialog);
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(screen.getByText('Added elsewhere')).toBeInTheDocument();
      expect(api.patch).not.toHaveBeenCalled();
    });
  });

  describe('duplicate supplier check across offers (#3203)', () => {
    const duplicateMessage = 'Für diesen Lieferanten sind bereits Daten für diese Kultur vorhanden.';

    const typeArticle = (entry: HTMLElement, value: string) => fireEvent.change(
      within(entry).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }), { target: { value } },
    );

    async function selectSupplier(dialog: HTMLElement, entry: HTMLElement, name: string) {
      fireEvent.mouseDown(within(entry).getByRole('combobox', { name: 'Saatgutlieferant' }));
      fireEvent.click(await screen.findByRole('option', { name }));
      await waitFor(() => expect(within(entry).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent(name));
      expect(dialog).toBeInTheDocument();
    }

    it('blocks editing an offer to another offer supplier before sending a write request', async () => {
      render(<Harness />);
      await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
      const dialog = screen.getByRole('dialog');
      const [entry] = within(dialog).getAllByTestId('crop-supplier-data-row');
      await waitFor(() => expect(within(entry).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));

      await selectSupplier(dialog, entry, 'Second supplier');
      const saveButton = within(dialog).getByRole('button', { name: 'Speichern' });
      expect(saveButton).not.toBeDisabled();
      fireEvent.click(saveButton);

      expect(await within(entry).findByText(duplicateMessage)).toBeInTheDocument();
      await waitFor(() => expect(within(entry).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveFocus());
      expect(within(entry).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveAccessibleDescription(duplicateMessage);
      expect(saveButton).not.toBeDisabled();
      expect(api.get).not.toHaveBeenCalled();
      expect(api.patch).not.toHaveBeenCalled();

      await selectSupplier(dialog, entry, 'Third supplier');
      expect(within(entry).queryByText(duplicateMessage)).not.toBeInTheDocument();
      expect(within(entry).getByRole('combobox', { name: 'Saatgutlieferant' })).not.toHaveAccessibleDescription();
      fireEvent.click(saveButton);
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({ id: 72, supplier_id: 2 }),
        expect.objectContaining({ id: 71, supplier_id: 3 }),
      ]);
    });

    it('blocks an added entry using another offer supplier, reveals it, and clears on discard', async () => {
      render(<Harness />);
      await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
      const dialog = screen.getByRole('dialog');
      await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));

      fireEvent.click(within(dialog).getByRole('button', { name: 'Weiteren Lieferanten zuordnen' }));
      const [first, added] = within(dialog).getAllByTestId('crop-supplier-data-row');
      await selectSupplier(dialog, added, 'Third supplier');
      typeArticle(added, 'Entered article');
      await selectSupplier(dialog, added, 'Second supplier');
      // Collapse the offending entry to verify reveal expands and focuses it.
      fireEvent.click(within(within(added).getByRole('heading', { level: 3 })).getByRole('button'));
      expect(within(within(added).getByRole('heading', { level: 3 })).getByRole('button')).toHaveAttribute('aria-expanded', 'false');

      const saveButton = within(dialog).getByRole('button', { name: 'Speichern' });
      fireEvent.click(saveButton);

      expect(await within(added).findByText(duplicateMessage)).toBeInTheDocument();
      expect(within(first).queryByText(duplicateMessage)).not.toBeInTheDocument();
      expect(within(within(added).getByRole('heading', { level: 3 })).getByRole('button')).toHaveAttribute('aria-expanded', 'true');
      await waitFor(() => expect(within(added).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveFocus());
      expect(api.patch).not.toHaveBeenCalled();

      fireEvent.click(within(added).getByRole('button', { name: 'Eintrag verwerfen: Second supplier' }));
      expect(within(dialog).queryByText(duplicateMessage)).not.toBeInTheDocument();
    });

    it('allows removing the opened offer and adding a new one for the same supplier', async () => {
      render(<Harness />);
      await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
      const dialog = screen.getByRole('dialog');
      await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));

      fireEvent.click(within(dialog).getByRole('button', { name: 'Lieferantendaten entfernen: First supplier' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Lieferant zuordnen' }));
      const [replacement] = within(dialog).getAllByTestId('crop-supplier-data-row');
      await selectSupplier(dialog, replacement, 'First supplier');
      fireEvent.change(within(replacement).getByRole('textbox', { name: 'Artikelbezeichnung beim Lieferanten' }), { target: { value: 'Replaced article' } });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Speichern' }));
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      expect(api.patch).toHaveBeenCalledWith(8, [
        expect.objectContaining({ id: 72, supplier_id: 2 }),
        expect.objectContaining({ supplier_id: 1, supplier_product_name: 'Replaced article' }),
      ]);
    });

    it('catches an offer added in another tab on the fresh crop read and focuses the offending supplier field', async () => {
      render(<Harness />);
      await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
      const dialog = screen.getByRole('dialog');
      await waitFor(() => expect(within(dialog).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));

      // Another tab adds Third supplier while this dialog is open.
      server.supplier_data!.push({ id: 73, supplier: suppliers[2], supplier_product_name: 'Added elsewhere' });

      fireEvent.click(within(dialog).getByRole('button', { name: 'Weiteren Lieferanten zuordnen' }));
      const [first, added] = within(dialog).getAllByTestId('crop-supplier-data-row');
      await selectSupplier(dialog, added, 'Third supplier');

      const saveButton = within(dialog).getByRole('button', { name: 'Speichern' });
      fireEvent.click(saveButton);

      expect(await within(added).findByText(duplicateMessage)).toBeInTheDocument();
      expect(within(first).queryByText(duplicateMessage)).not.toBeInTheDocument();
      await waitFor(() => expect(within(added).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveFocus());
      expect(saveButton).not.toBeDisabled();
      expect(api.get).toHaveBeenCalledTimes(1);
      expect(api.patch).not.toHaveBeenCalled();

      // Re-saving without changing is now caught locally without another read or write.
      fireEvent.click(saveButton);
      expect(api.get).toHaveBeenCalledTimes(1);
      expect(api.patch).not.toHaveBeenCalled();

      // Removing the conflicting entry clears the message and allows saving.
      fireEvent.click(within(added).getByRole('button', { name: 'Eintrag verwerfen: Third supplier' }));
      expect(within(dialog).queryByText(duplicateMessage)).not.toBeInTheDocument();
    });

    it('keeps the same duplicate supplier validation and focus behavior in the phone editor', async () => {
      const originalMatchMedia = window.matchMedia;
      Object.defineProperty(window, 'matchMedia', {
        writable: true,
        configurable: true,
        value: (query: string) => ({
          matches: /max-width:\s*(599\.95|600|900)px/.test(query),
          media: query,
          onchange: null,
          addListener: vi.fn(),
          removeListener: vi.fn(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(),
        }),
      });
      try {
        render(<Harness />);
        await openSupplierAction('Lieferantendaten bearbeiten: First supplier');
        const dialog = screen.getByRole('dialog');
        expect(dialog).toHaveClass('MuiDialog-paperFullScreen');
        const [entry] = within(dialog).getAllByTestId('crop-supplier-data-row');
        await waitFor(() => expect(within(entry).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveTextContent('First supplier'));

        await selectSupplier(dialog, entry, 'Second supplier');
        const saveButton = within(dialog).getByRole('button', { name: 'Speichern' });
        expect(saveButton).not.toBeDisabled();
        fireEvent.click(saveButton);

        expect(await within(entry).findByText(duplicateMessage)).toBeInTheDocument();
        await waitFor(() => expect(within(entry).getByRole('combobox', { name: 'Saatgutlieferant' })).toHaveFocus());
        expect(api.get).not.toHaveBeenCalled();
        expect(api.patch).not.toHaveBeenCalled();
      } finally {
        Object.defineProperty(window, 'matchMedia', {
          writable: true,
          configurable: true,
          value: originalMatchMedia,
        });
      }
    });
  });
});
