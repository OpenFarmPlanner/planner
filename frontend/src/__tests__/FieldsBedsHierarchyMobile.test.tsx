import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import FieldsBedsHierarchyMobile from '../pages/FieldsBedsHierarchyMobile';
import type { Bed, Field, Location } from '../api/api';
import type { HierarchyDataState } from '../components/hierarchy/hooks/useHierarchyData';

const {
  locationUpdateMock,
  fieldCreateMock,
  bedCreateMock,
} = vi.hoisted(() => ({
  locationUpdateMock: vi.fn(),
  fieldCreateMock: vi.fn(),
  bedCreateMock: vi.fn(),
}));

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    locationAPI: {
      ...actual.locationAPI,
      update: locationUpdateMock,
    },
    fieldAPI: {
      ...actual.fieldAPI,
      create: fieldCreateMock,
    },
    bedAPI: {
      ...actual.bedAPI,
      create: bedCreateMock,
    },
  };
});

function MobileHierarchyHarness({
  initialLocations,
  initialFields = [],
  initialBeds = [],
  initialEntry = '/app/fields-beds',
}: {
  initialLocations: Location[];
  initialFields?: Field[];
  initialBeds?: Bed[];
  initialEntry?: string;
}) {
  const [locations, setLocations] = useState<Location[]>(initialLocations);
  const [fields, setFields] = useState<Field[]>(initialFields);
  const [beds, setBeds] = useState<Bed[]>(initialBeds);
  const [error, setError] = useState('');

  const hierarchyData: HierarchyDataState = {
    loading: false,
    hasLoaded: true,
    hasCurrentSeasonData: true,
    error,
    setError,
    locations,
    setLocations,
    fields,
    setFields,
    beds,
    setBeds,
    fetchData: vi.fn().mockResolvedValue(undefined),
  };

  return (
    <MemoryRouter initialEntries={[initialEntry]}>
      <FieldsBedsHierarchyMobile hierarchyData={hierarchyData} projectId={1} />
    </MemoryRouter>
  );
}

describe('FieldsBedsHierarchyMobile', () => {
  beforeEach(() => {
    locationUpdateMock.mockReset();
    fieldCreateMock.mockReset();
    bedCreateMock.mockReset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('expands a collapsed location after saving a single new parcel (#3314)', async () => {
    const user = userEvent.setup();
    fieldCreateMock.mockResolvedValue({
      data: { id: 10, name: 'Nordfeld', location: 1 },
    });

    render(<MobileHierarchyHarness initialLocations={[{ id: 1, name: 'Hofstelle' }]} />);

    await user.click(screen.getByRole('button', { name: /Hofstelle/ }));
    const editDialog = await screen.findByRole('dialog');
    await user.click(within(editDialog).getByRole('button', { name: 'Weitere Aktionen' }));
    await user.click(await screen.findByRole('menuitem', { name: /Parzelle hinzufügen/ }));

    const createDialog = await screen.findByRole('dialog');
    expect(within(createDialog).getByRole('heading', { name: 'Parzelle hinzufügen' })).toBeInTheDocument();
    await user.type(within(createDialog).getByLabelText('Name'), 'Nordfeld');
    await user.click(within(createDialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(fieldCreateMock).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Nordfeld',
      location: 1,
    }));
    expect(screen.getByRole('button', { name: /^Nordfeld/ })).toBeVisible();
  });

  it('expands a collapsed parcel after saving a single new bed (#3314)', async () => {
    const user = userEvent.setup();
    bedCreateMock.mockResolvedValue({
      data: { id: 101, name: 'Beet 1', field: 10, length_m: 10, width_m: 0.75, area_sqm: 7.5 },
    });

    render(
      <MobileHierarchyHarness
        initialLocations={[{ id: 1, name: 'Hofstelle' }]}
        initialFields={[{ id: 10, name: 'Nordfeld', location: 1 }]}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Aufklappen: Hofstelle' }));
    await user.click(screen.getByRole('button', { name: /^Nordfeld/ }));

    const editDialog = await screen.findByRole('dialog');
    await user.click(within(editDialog).getByRole('button', { name: 'Weitere Aktionen' }));
    await user.click(await screen.findByRole('menuitem', { name: /Beet hinzufügen/ }));

    const createDialog = await screen.findByRole('dialog');
    expect(within(createDialog).getByRole('heading', { name: 'Beet hinzufügen' })).toBeInTheDocument();
    await user.type(within(createDialog).getByLabelText('Name'), 'Beet 1');
    await user.click(within(createDialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bedCreateMock).toHaveBeenCalledWith(expect.objectContaining({
      name: 'Beet 1',
      field: 10,
    }));
    expect(screen.getByRole('button', { name: /^Beet 1/ })).toBeVisible();
  });

  it('expands both collapsed location and parcel after saving a bed from the createBed deep link (#3314)', async () => {
    const user = userEvent.setup();
    bedCreateMock.mockResolvedValue({
      data: { id: 102, name: 'Beet 2', field: 10, length_m: 10, width_m: 0.75, area_sqm: 7.5 },
    });

    render(
      <MobileHierarchyHarness
        initialLocations={[{ id: 1, name: 'Hofstelle' }]}
        initialFields={[{ id: 10, name: 'Nordfeld', location: 1 }]}
        initialEntry="/app/fields-beds?createBed=true"
      />,
    );

    const createDialog = await screen.findByRole('dialog');
    expect(within(createDialog).getByRole('heading', { name: 'Beet hinzufügen' })).toBeInTheDocument();
    await user.type(within(createDialog).getByLabelText('Name'), 'Beet 2');
    await user.click(within(createDialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /^Nordfeld/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /^Beet 2/ })).toBeVisible();
  });

  it('keeps a collapsed location collapsed when editing it instead of creating a child', async () => {
    const user = userEvent.setup();
    locationUpdateMock.mockResolvedValue({
      data: { id: 1, name: 'Hofstelle Neu', notes: '', length_m: null, width_m: null },
    });

    render(
      <MobileHierarchyHarness
        initialLocations={[{ id: 1, name: 'Hofstelle' }]}
        initialFields={[{ id: 10, name: 'Nordfeld', location: 1 }]}
      />,
    );

    expect(screen.queryByRole('button', { name: /^Nordfeld/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /^Hofstelle/ }));
    const editDialog = await screen.findByRole('dialog');
    const nameInput = within(editDialog).getByLabelText('Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Hofstelle Neu');
    await user.click(within(editDialog).getByRole('button', { name: 'Speichern' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /^Hofstelle Neu/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /^Nordfeld/ })).not.toBeInTheDocument();
  });

  it('parses thousands separators and comma decimals and rejects trailing text in the mobile sheet (#3290)', async () => {
    const { default: i18n } = await import('../i18n');
    const user = userEvent.setup();
    fieldCreateMock.mockResolvedValue({
      data: { id: 20, name: 'Big Parcel', location: 1, length_m: 1000, width_m: 1.5, area_sqm: 1500 },
    });

    await i18n.changeLanguage('en');
    let unmount: (() => void) | undefined;
    try {
      ({ unmount } = render(<MobileHierarchyHarness initialLocations={[{ id: 1, name: 'Main Farm' }]} />));

      await user.click(screen.getByRole('button', { name: /Main Farm/ }));
      const editDialog = await screen.findByRole('dialog');
      await user.click(within(editDialog).getByRole('button', { name: 'More actions' }));
      await user.click(await screen.findByRole('menuitem', { name: /Add field/ }));

      const createDialog = await screen.findByRole('dialog');
      await user.type(within(createDialog).getByLabelText('Name'), 'Big Parcel');
      const lengthInput = within(createDialog).getByLabelText('Length (m)');
      const widthInput = within(createDialog).getByLabelText('Width (m)');

      await user.type(lengthInput, '12abc');
      await user.click(within(createDialog).getByRole('button', { name: 'Save' }));
      expect(await within(createDialog).findByText('Length must be a valid number.')).toBeVisible();
      expect(fieldCreateMock).not.toHaveBeenCalled();

      await user.clear(lengthInput);
      await user.type(lengthInput, '1,000');
      await user.type(widthInput, '1,5');
      await user.click(within(createDialog).getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(fieldCreateMock).toHaveBeenCalledWith(expect.objectContaining({
        name: 'Big Parcel',
        length_m: 1000,
        width_m: 1.5,
      }));
    } finally {
      unmount?.();
      await i18n.changeLanguage('de');
    }
  });
});
