import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Button, Dialog, DialogActions, DialogTitle } from '@mui/material';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicCropLibraryDialog } from '../crop-library/components/PublicCropLibraryDialog';
import { publicCropAPI } from '../api/api';
import type { PublicCrop } from '../api/types';
import i18n from '../i18n/config';

const crop: PublicCrop = {
  id: 1,
  status: 'published',
  name: 'Tomate',
  variety: 'Roma',
  growth_duration_pre_cultivation_days: 70,
  harvest_duration_days: 28,
  version: 1,
};

const lettuceCrop: PublicCrop = {
  id: 2,
  status: 'published',
  name: 'Salat',
  variety: 'Maikönig',
  growth_duration_pre_cultivation_days: 45,
  harvest_duration_days: 10,
  version: 1,
};

const carrotCrop: PublicCrop = {
  id: 3,
  status: 'published',
  name: 'Möhre',
  variety: 'Nantaise',
  growth_duration_pre_cultivation_days: 90,
  harvest_duration_days: 21,
  version: 1,
};

const originalMatchMedia = window.matchMedia;

function createMatchMedia(width: number) {
  return vi.fn().mockImplementation((query: string) => {
    const minWidth = query.match(/min-width:\s*(\d+(?:\.\d+)?)px/);
    const maxWidth = query.match(/max-width:\s*(\d+(?:\.\d+)?)px/);
    const matchesMinWidth = !minWidth || width >= Number(minWidth[1]);
    const matchesMaxWidth = !maxWidth || width <= Number(maxWidth[1]);

    return {
      matches: matchesMinWidth && matchesMaxWidth,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
  });
}

function mockMobileViewport(): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: createMatchMedia(390),
  });
}

function mockDesktopViewport(): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: createMatchMedia(1024),
  });
}

function renderDialog(props: Parameters<typeof PublicCropLibraryDialog>[0]): ReturnType<typeof render> {
  return render(
    <MemoryRouter>
      <PublicCropLibraryDialog {...props} />
    </MemoryRouter>,
  );
}

describe('PublicCropLibraryDialog', () => {
  it('shows a perennial first-harvest delay without an annual window', async () => {
    mockDesktopViewport();
    const perennial: PublicCrop = {
      ...crop, name: 'Apfel', life_cycle: 'perennial', recommended_planning_type: 'perennial', annual_harvest_window: '',
      first_harvest_delay_years: 0,
    };
    renderDialog({
      open: true, loading: false, error: null, importingId: null, crops: [perennial],
      initialSelectedId: perennial.id, onClose: vi.fn(), onSearch: vi.fn(), onImport: vi.fn(),
    });
    const delay = await screen.findByText('Jahre bis zur ersten Ernte:', { exact: true });
    expect(delay.parentElement).toHaveTextContent(/: 0$/);
  });

  it('lists the growth duration of each cultivation type the entry offers (#3500)', async () => {
    renderDialog({
      open: true, loading: false, error: null, importingId: null, initialSelectedId: crop.id,
      crops: [{ ...crop, cultivation_types: ['pre_cultivation', 'direct_sowing'], growth_duration_direct_sowing_days: 84 }],
      onClose: vi.fn(), onSearch: vi.fn(), onImport: vi.fn(),
    });
    expect((await screen.findByText('Pflanzung: Wachstumsdauer (Tage):')).parentElement).toHaveTextContent(/: 70$/);
    expect(screen.getByText('Direktsaat: Wachstumsdauer (Tage):').parentElement).toHaveTextContent(/: 84$/);
  });

  it('selects only eligible visible cultures and retains hidden selections through filter changes', async () => {
    mockDesktopViewport();
    const tomato = { ...crop, id: 20, variety: '', crop_species: 101 };
    const carrot = { ...carrotCrop, id: 21, variety: '', crop_species: 102 };
    const pending: PublicCrop = { ...lettuceCrop, id: 22, variety: '', crop_species: 103, crop_species_status: 'proposed' };
    const onBatchComplete = vi.fn();
    const onImport = vi.fn();
    renderDialog({ open: true, loading: false, error: null, importingId: null, activeProjectId: 57,
      crops: [tomato, carrot, pending, { ...crop, crop_species: 101 }],
      onClose: vi.fn(), onSearch: vi.fn(), onImport, onBatchComplete });
    const user = userEvent.setup();
    const mode = screen.getByRole('button', { name: 'Kulturen auswählen', exact: true });
    await user.click(mode);
    // The select-all checkbox of the selection bar plus the two selectable rows.
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(screen.queryByRole('checkbox', { name: /Roma|Salat/ })).not.toBeInTheDocument();
    await user.type(screen.getByRole('textbox'), 'Tomate');
    await user.click(screen.getByRole('checkbox', { name: 'Sichtbare Kulturen auswählen (1)' }));
    expect(screen.getByRole('checkbox', { name: 'Tomate auswählen' })).toBeChecked();
    await user.clear(screen.getByRole('textbox'));
    await user.click(screen.getByRole('button', { name: i18n.t('filters.openAdvanced', { ns: 'crops' }) }));
    await user.type(screen.getByLabelText(i18n.t('filters.growthDaysMin', { ns: 'crops' })), '80');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('checkbox', { name: 'Tomate auswählen' })).not.toBeInTheDocument();
    expect(screen.getByText('1 ausgewählt', { exact: true })).toBeVisible();
    await user.click(screen.getByRole('checkbox', { name: 'Sichtbare Kulturen auswählen (1)' }));
    expect(screen.getByRole('checkbox', { name: 'Möhre auswählen' })).toBeChecked();
    expect(screen.getByText('2 ausgewählt', { exact: true })).toBeVisible();
    await user.click(screen.getByRole('checkbox', { name: 'Sichtbare Kulturen abwählen (1)' }));
    expect(screen.getByText('1 ausgewählt', { exact: true })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Auswahl abbrechen' }));
    await waitFor(() => expect(mode).toHaveFocus());
    expect(mode).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(onImport).not.toHaveBeenCalled();
    expect(onBatchComplete).not.toHaveBeenCalled();
  });

  it('preserves search and the selected entry when a comparison crosses a responsive breakpoint', async () => {
    mockDesktopViewport();
    const props = { open: true, loading: false, error: null, crops: [crop], importingId: null,
      onClose: vi.fn(), onSearch: vi.fn(), onImport: vi.fn() };
    const view = renderDialog(props);
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox'), 'Tomate');
    await user.click(screen.getByRole('button', { name: i18n.t('filters.openAdvanced', { ns: 'crops' }) }));
    await user.type(screen.getByLabelText(i18n.t('filters.growthDaysMin', { ns: 'crops' })), '1');
    await user.keyboard('{Escape}');
    await user.click(await screen.findByRole('option', { name: 'Tomate (Roma)' }));
    mockMobileViewport();
    view.rerender(<MemoryRouter><PublicCropLibraryDialog {...props} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('Tomate'));
    expect(screen.getByRole('button', { name: 'Importieren und verknüpfen' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: i18n.t('filters.openAdvanced', { ns: 'crops' }) }));
    expect(screen.getByLabelText(i18n.t('filters.growthDaysMin', { ns: 'crops' }))).toHaveValue(1);
  });
  it('shows linked status by the title without offering another import', async () => {
    const onImport = vi.fn();
    renderDialog({ open: true, loading: false, error: null, importingId: null,
      crops: [{ ...crop, project_import_status: {
        crop_id: 9, crop_name: 'Tomate (Roma)', is_modified_from_source: false, is_up_to_date: true,
      } }], initialSelectedId: crop.id, onClose: vi.fn(), onSearch: vi.fn(), onImport });
    expect(await screen.findByTestId('public-crop-link-status')).toHaveTextContent('Bereits verknüpft');
    expect(screen.queryByRole('button', { name: 'Bereits verknüpft' })).not.toBeInTheDocument();
    expect(onImport).not.toHaveBeenCalled();
  });

  it.each([
    { linked: false, hasVarieties: true, expected: 'Kultur importieren', selector: true },
    { linked: false, hasVarieties: false, expected: 'Kultur importieren', selector: false },
    { linked: true, hasVarieties: true, expected: 'Sorten importieren', selector: true },
    { linked: true, hasVarieties: false, expected: null, selector: false },
  ])('uses the full species response for the primary action ($linked, $hasVarieties)', async ({
    linked, hasVarieties, expected, selector,
  }) => {
    const projectStatus = { crop_id: 9, is_modified_from_source: false, is_up_to_date: true };
    const parent: PublicCrop = {
      ...crop, id: 20, variety: '', crop_species: 101, project_import_status: linked ? projectStatus : undefined,
    };
    const varieties: PublicCrop[] = hasVarieties ? [
      { ...crop, id: 21, crop_species: 101, project_import_status: { ...projectStatus, crop_id: 10 } },
      { ...crop, id: 22, crop_species: 101, project_import_status: undefined },
    ] : [];
    const listAll = vi.spyOn(publicCropAPI, 'listAll').mockResolvedValue({
      results: [parent, ...varieties], count: 1 + varieties.length, next: null, previous: null,
    });
    const onImport = vi.fn();
    const onImportVarieties = vi.fn();
    const props = {
      open: true, loading: false, error: null, importingId: null, crops: [parent],
      activeProjectId: 57, initialSelectedId: parent.id, onClose: vi.fn(), onSearch: vi.fn(), onImport, onImportVarieties,
    };
    const view = renderDialog(props);

    expect(await screen.findByText(hasVarieties
      ? '2 Sorten verfügbar · 1 noch nicht verknüpft'
      : '0 Sorten verfügbar · 0 noch nicht verknüpft')).toBeVisible();
    expect(listAll).toHaveBeenCalledWith({ crop_species: 101 });
    if (expected) {
      const action = screen.getByRole('button', { name: expected, exact: true });
      expect(action).toBeEnabled();
      await userEvent.click(action);
      expect(selector ? onImportVarieties : onImport).toHaveBeenCalledWith(parent);
      expect(selector ? onImport : onImportVarieties).not.toHaveBeenCalled();
    } else {
      expect(screen.queryByRole('button', { name: /importieren|Bereits verknüpft/ })).not.toBeInTheDocument();
      const refreshedParent = { ...parent };
      listAll.mockResolvedValue({
        results: [refreshedParent, { ...crop, crop_species: 101 }], count: 2, next: null, previous: null,
      });
      view.rerender(<MemoryRouter><PublicCropLibraryDialog {...props} crops={[refreshedParent]} /></MemoryRouter>);
      expect(await screen.findByText('1 Sorte verfügbar · 1 noch nicht verknüpft')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Sorten importieren', exact: true })).toBeEnabled();
      expect(onImport).not.toHaveBeenCalled();
      expect(onImportVarieties).not.toHaveBeenCalled();
    }
  });

  it('can retry loading a linked culture’s varieties without leaving its selected entry', async () => {
    const parent: PublicCrop = {
      ...crop, id: 20, variety: '', crop_species: 101, project_import_status: {
        crop_id: 9, is_modified_from_source: false, is_up_to_date: true,
      },
    };
    const child: PublicCrop = { ...crop, crop_species: 101 };
    const listAll = vi.spyOn(publicCropAPI, 'listAll')
      .mockRejectedValueOnce(new Error('Variety read unavailable'))
      .mockResolvedValueOnce({ results: [parent, child], count: 2, next: null, previous: null });
    const onImportVarieties = vi.fn();
    renderDialog({
      open: true, loading: false, error: null, importingId: null, crops: [parent],
      activeProjectId: 57, initialSelectedId: parent.id, initialQuery: 'Tomate',
      onClose: vi.fn(), onSearch: vi.fn(), onImport: vi.fn(), onImportVarieties,
    });

    await screen.findByText('Die Kulturbibliothek konnte nicht geladen werden.');
    expect(screen.queryByRole('button', { name: 'Sorten importieren', exact: true })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Erneut versuchen', exact: true }));
    const summary = await screen.findByText('1 Sorte verfügbar · 1 noch nicht verknüpft');
    expect(summary.parentElement).toHaveFocus();
    expect(screen.getByRole('textbox')).toHaveValue('Tomate');
    expect(listAll.mock.calls).toEqual([[{ crop_species: 101 }], [{ crop_species: 101 }]]);
    await userEvent.click(screen.getByRole('button', { name: 'Sorten importieren', exact: true }));
    expect(onImportVarieties).toHaveBeenCalledWith(parent);
  });
  beforeEach(() => {
    mockMobileViewport();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState({ page: 'crops' }, '', '/app/crops');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: originalMatchMedia,
    });
  });

  it('closes the mobile dialog when the browser history entry is popped', async () => {
    const onClose = vi.fn();

    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [crop],
        importingId: null,
        onClose,
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    await waitFor(() => {
      expect(window.history.state).toMatchObject({
        openFarmPlannerPublicCropLibrary: expect.any(String),
      });
    });

    act(() => {
      window.history.back();
    });

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(window.location.pathname).toBe('/app/crops');
    });
  });

  it('closes immediately when the mobile cancel button is clicked', async () => {
    function ClosableDialog() {
      const [open, setOpen] = useState(true);

      return (
        <PublicCropLibraryDialog
          open={open}
          loading={false}
          error={null}
          crops={[crop]}
          importingId={null}
          onClose={() => setOpen(false)}
          onSearch={vi.fn()}
          onImport={vi.fn()}
        />
      );
    }

    render(
      <MemoryRouter>
        <ClosableDialog />
      </MemoryRouter>,
    );

    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(window.location.pathname).toBe('/app/crops');
    });
  });

  it('uses a full viewport mobile paper with an opaque background', async () => {
    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [crop],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    const dialog = await screen.findByRole('dialog');
    const paper = dialog.closest('.MuiDialog-paper');

    expect(paper).toHaveClass('MuiDialog-paperFullScreen');
    expect(paper).toHaveClass('MuiDialog-paperWidthFalse');
    expect(paper).not.toHaveStyle({ backgroundColor: 'transparent' });
  });

  it('asks for a selection in the detail empty state and keeps the sharing hint secondary', async () => {
    mockDesktopViewport();

    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [crop],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    await screen.findByRole('dialog');

    expect(screen.getByText('Die Kulturbibliothek wächst mit der Community')).toBeInTheDocument();
    expect(screen.getByText('Teile deine bewährten Kulturen und Sorten mit anderen. Je mehr Betriebe mitmachen, desto besser wird die Bibliothek für alle.')).toBeInTheDocument();
    const shareHint = screen.getByText(/^Teile eigene Kulturen/);
    expect(shareHint).toHaveTextContent(
      'Teile eigene Kulturen über das Symbol neben der Kultur in deiner Kulturliste oder mit „In Bibliothek teilen“ in der Kultur.',
    );
    expect(shareHint).toHaveClass('MuiTypography-caption');
    const statusCircle = within(shareHint).getByTestId('crop-library-status-circle');
    expect(statusCircle).toHaveAttribute('data-status', 'notLinked');
    expect(statusCircle).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByTestId('MoreVertIcon')).not.toBeInTheDocument();
    expect(screen.queryByText(/⋮|Drei-Punkte|So geht/)).not.toBeInTheDocument();
  });

  it('shows the empty-state text in the single-column layout', async () => {
    mockMobileViewport();

    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [crop],
        importingId: null,
        initialSelectedId: 999,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    await screen.findByRole('dialog');

    expect(await screen.findByText('Teile deine bewährten Kulturen und Sorten mit anderen. Je mehr Betriebe mitmachen, desto besser wird die Bibliothek für alle.')).toBeInTheDocument();
  });

  it('explains the disabled import button while nothing is selected', async () => {
    mockDesktopViewport();
    const user = userEvent.setup();

    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [crop],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    const importButton = await screen.findByRole('button', { name: 'Importieren und verknüpfen' });
    expect(importButton).toBeDisabled();
    await user.hover(importButton.parentElement as HTMLElement);
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Wähle zuerst einen Eintrag aus.');
  });

  it('presents the picker as an import dialog and imports the selected crop', async () => {
    mockDesktopViewport();
    const onImport = vi.fn();

    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [crop],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport,
      },
    );

    expect(await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Kulturbibliothek öffnen' })).toHaveAttribute('href', '/app/crop-library');
    expect(screen.getByRole('button', { name: 'Importieren und verknüpfen' })).toBeDisabled();

    fireEvent.click(screen.getByRole('option', { name: 'Tomate' }));
    fireEvent.click(screen.getByRole('button', { name: 'Importieren und verknüpfen' }));

    expect(onImport).toHaveBeenCalledWith(crop);
  });

  it('uses localized public crop titles in the picker list and detail pane', async () => {
    mockDesktopViewport();
    const localizedCrop: PublicCrop = {
      ...crop,
      name: 'Ackerbohne',
      variety: 'Hangdown',
      display_name: 'Broad bean',
      display_language_code: 'en',
    };

    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [localizedCrop],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    fireEvent.click(await screen.findByRole('option', { name: /Broad bean/ }));
    expect(screen.getByRole('heading', { level: 6, name: 'Broad bean (Hangdown)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Ackerbohne/ })).not.toBeInTheDocument();
  });

  it('renders the notes like the library detail view, with the fallback hint and lang attribute', async () => {
    mockDesktopViewport();
    await i18n.changeLanguage('en');
    try {
      renderDialog(
        {
          open: true,
          loading: false,
          error: null,
          crops: [{
            ...crop,
            notes: '### Ernte\n\n- Ernte der reifen **Hülsen.**\u200B',
            description: '### Ernte\n\n- Ernte der reifen **Hülsen.**\u200B',
            description_language_code: 'de',
            original_language_code: 'de',
          }],
          importingId: null,
          onClose: vi.fn(),
          onSearch: vi.fn(),
          onImport: vi.fn(),
        },
      );

      fireEvent.click(await screen.findByRole('option', { name: /Tomate/ }));

      expect(screen.getByRole('heading', { level: 6, name: 'Notes' })).toBeInTheDocument();
      expect(screen.getByText('Only available in German')).toBeInTheDocument();
      const bold = screen.getByText('Hülsen.');
      expect(bold.tagName).toBe('STRONG');
      expect(bold.closest('[lang]')).toHaveAttribute('lang', 'de');
      expect(screen.getByRole('heading', { level: 3, name: 'Ernte' })).toBeInTheDocument();
      expect(screen.queryByText(/\*\*/)).not.toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('de');
    }
  });

  it('shows no fallback hint when the notes are in the UI language', async () => {
    mockDesktopViewport();
    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [{ ...crop, description: 'Robuste Sorte.', description_language_code: 'de' }],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    fireEvent.click(await screen.findByRole('option', { name: /Tomate/ }));

    expect(screen.getByText('Robuste Sorte.')).toBeInTheDocument();
    expect(screen.queryByText(/Nur auf .* verfügbar/)).not.toBeInTheDocument();
  });

  it('supports keyboard navigation in the desktop import list', async () => {
    mockDesktopViewport();
    const user = userEvent.setup();
    const onImport = vi.fn();

    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [crop, lettuceCrop, carrotCrop],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport,
      },
    );

    expect(await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' })).toBeInTheDocument();

    // Each fixture crop is its own single-variety group with no general
    // entry, so the keyboard flow mirrors the full public crop library page:
    // Enter opens a group, arrows then move through the visible rows.
    screen.getByRole('option', { name: 'Möhre' }).focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('option', { name: 'Möhre (Nantaise)' })).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('heading', { level: 6, name: 'Möhre (Nantaise)' })).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Salat' })).toHaveFocus();
    });

    await user.keyboard('{Enter}');
    expect(await screen.findByRole('option', { name: 'Salat (Maikönig)' })).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('heading', { level: 6, name: 'Salat (Maikönig)' })).toBeInTheDocument();

    await user.keyboard('{End}');
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Tomate' })).toHaveFocus();
    });

    await user.keyboard('{Enter}');
    expect(await screen.findByRole('option', { name: 'Tomate (Roma)' })).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('heading', { level: 6, name: 'Tomate (Roma)' })).toBeInTheDocument();

    await user.keyboard('{Home}');
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Möhre' })).toHaveFocus();
    });

    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('heading', { level: 6, name: 'Möhre (Nantaise)' })).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Möhre (Nantaise)' })).toHaveFocus();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Importieren und verknüpfen' }));
    expect(onImport).toHaveBeenCalledWith(carrotCrop);
  });

  it('keeps list navigation scoped away from the import dialog search field', async () => {
    mockDesktopViewport();
    const user = userEvent.setup();

    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [crop, lettuceCrop],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    await screen.findByRole('dialog', { name: 'Aus Kulturbibliothek importieren' });
    const searchInput = screen.getByLabelText('Kulturen suchen');
    searchInput.focus();

    await user.keyboard('{ArrowDown}');

    expect(screen.getByText('Die Kulturbibliothek wächst mit der Community')).toBeInTheDocument();
    expect(searchInput).toHaveFocus();
  });

  it('returns from a mobile entry to the filtered results with the back control', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderDialog({ open: true, loading: false, error: null, importingId: null, crops: [crop, lettuceCrop, carrotCrop],
      onClose, onSearch: vi.fn(), onImport: vi.fn() });
    const filterLabel = i18n.t('filters.openAdvanced', { ns: 'crops' });
    const growthDaysMinLabel = i18n.t('filters.growthDaysMin', { ns: 'crops' });

    await user.type(screen.getByRole('textbox'), 'a');
    await user.click(screen.getByRole('button', { name: filterLabel }));
    await user.type(screen.getByLabelText(growthDaysMinLabel), '50');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('option', { name: 'Salat' })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('option', { name: 'Tomate (Roma)' }));

    expect(screen.getByRole('heading', { level: 6, name: 'Tomate (Roma)' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await waitFor(() => expect(window.history.state).toMatchObject({
      openFarmPlannerPublicCropLibrary: expect.any(String),
      openFarmPlannerPublicCropLibraryDetail: expect.any(String),
    }));

    await user.click(screen.getByRole('button', { name: 'Zurück zur Liste' }));

    const selectedResult = await screen.findByRole('option', { name: 'Tomate (Roma)' });
    await waitFor(() => expect(selectedResult).toHaveFocus());
    expect(selectedResult).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('button', { name: 'Zurück zur Liste' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('a');
    expect(screen.getByRole('option', { name: 'Möhre' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Salat' })).not.toBeInTheDocument();
    await waitFor(() => expect(window.history.state).not.toHaveProperty('openFarmPlannerPublicCropLibraryDetail'));
    expect(window.history.state).toMatchObject({ openFarmPlannerPublicCropLibrary: expect.any(String) });
    await user.click(screen.getByRole('button', { name: filterLabel }));
    expect(screen.getByLabelText(growthDaysMinLabel)).toHaveValue(50);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('steps back from a mobile entry to the results on browser Back and closes on the next Back', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderDialog({ open: true, loading: false, error: null, importingId: null, crops: [crop, lettuceCrop],
      onClose, onSearch: vi.fn(), onImport: vi.fn() });

    await user.click(await screen.findByRole('option', { name: 'Tomate' }));
    expect(screen.getByRole('heading', { level: 6, name: 'Tomate (Roma)' })).toBeInTheDocument();
    await waitFor(() => expect(window.history.state).toMatchObject({
      openFarmPlannerPublicCropLibraryDetail: expect.any(String),
    }));

    act(() => {
      window.history.back();
    });

    const selectedResult = await screen.findByRole('option', { name: 'Tomate (Roma)' });
    await waitFor(() => expect(selectedResult).toHaveFocus());
    expect(screen.queryByRole('heading', { level: 6, name: 'Tomate (Roma)' })).not.toBeInTheDocument();
    expect(window.history.state).toMatchObject({ openFarmPlannerPublicCropLibrary: expect.any(String) });
    expect(window.history.state).not.toHaveProperty('openFarmPlannerPublicCropLibraryDetail');
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      window.history.back();
    });

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('keeps Escape returning from a mobile entry to the results and closing from the list', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderDialog({ open: true, loading: false, error: null, importingId: null, crops: [crop, lettuceCrop],
      initialSelectedId: crop.id, onClose, onSearch: vi.fn(), onImport: vi.fn() });

    expect(await screen.findByRole('heading', { level: 6, name: 'Tomate (Roma)' })).toBeInTheDocument();
    await user.keyboard('{Escape}');

    const selectedResult = await screen.findByRole('option', { name: 'Tomate (Roma)' });
    await waitFor(() => expect(selectedResult).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the desktop split view without a back control or step history entry', async () => {
    mockDesktopViewport();
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderDialog({ open: true, loading: false, error: null, importingId: null, crops: [crop, lettuceCrop],
      onClose, onSearch: vi.fn(), onImport: vi.fn() });

    await user.click(await screen.findByRole('option', { name: 'Tomate' }));

    expect(screen.getByRole('heading', { level: 6, name: 'Tomate (Roma)' })).toBeInTheDocument();
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zurück zur Liste' })).not.toBeInTheDocument();
    expect(window.history.state).toEqual({ page: 'crops' });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves both mobile history entries before opening the full library from an entry', async () => {
    const user = userEvent.setup();
    const goSpy = vi.spyOn(window.history, 'go');
    const onClose = vi.fn();
    const historyStatesOnArrival: unknown[] = [];
    function ClosableDialog() {
      const [open, setOpen] = useState(true);
      return (
        <PublicCropLibraryDialog open={open} loading={false} error={null} importingId={null} crops={[crop, lettuceCrop]}
          onClose={() => { onClose(); setOpen(false); }} onSearch={vi.fn()} onImport={vi.fn()} />
      );
    }
    function FullLibraryPage() {
      historyStatesOnArrival.push(window.history.state);
      return <h1>Full library</h1>;
    }
    render(
      <MemoryRouter initialEntries={['/app/crops']}>
        <Routes>
          <Route path="/app/crops" element={<ClosableDialog />} />
          <Route path="/app/crop-library" element={<FullLibraryPage />} />
        </Routes>
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole('option', { name: 'Tomate' }));
    await waitFor(() => expect(window.history.state).toMatchObject({
      openFarmPlannerPublicCropLibrary: expect.any(String),
      openFarmPlannerPublicCropLibraryDetail: expect.any(String),
    }));
    const fullLibraryLink = screen.getByRole('link', { name: i18n.t('library.openFullPage', { ns: 'crops' }) });
    expect(fullLibraryLink).toHaveAttribute('href', '/app/crop-library');

    await user.click(fullLibraryLink);

    expect(await screen.findByRole('heading', { name: 'Full library' })).toBeInTheDocument();
    expect(historyStatesOnArrival[0]).toEqual({ page: 'crops' });
    expect(goSpy).toHaveBeenCalledTimes(1);
    expect(goSpy).toHaveBeenCalledWith(-2);
    expect(onClose).toHaveBeenCalledTimes(1);
    goSpy.mockRestore();
  });

  it('lets Back close a dialog the page stacked on a mobile entry before returning to the results', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const species: PublicCrop = { ...crop, id: 30, variety: '', crop_species: 101 };
    const variety: PublicCrop = { ...crop, id: 31, crop_species: 101 };
    vi.spyOn(publicCropAPI, 'listAll').mockResolvedValue({ results: [species, variety], count: 2, next: null, previous: null });
    function PageWithVarietyImport() {
      const [varietyParent, setVarietyParent] = useState<PublicCrop | null>(null);
      return (
        <>
          <PublicCropLibraryDialog open loading={false} error={null} importingId={null} crops={[species, variety, lettuceCrop]}
            onClose={onClose} onSearch={vi.fn()} onImport={vi.fn()} onImportVarieties={setVarietyParent}
            stackedDialogOpen={varietyParent !== null} onCloseStackedDialog={() => setVarietyParent(null)} />
          <Dialog open={varietyParent !== null} aria-labelledby="stacked-variety-title">
            <DialogTitle id="stacked-variety-title">Sorten auswählen</DialogTitle>
            <DialogActions><Button onClick={() => setVarietyParent(null)}>Schließen</Button></DialogActions>
          </Dialog>
        </>
      );
    }
    render(<MemoryRouter><PageWithVarietyImport /></MemoryRouter>);
    const varietyDialog = () => screen.queryByRole('dialog', { name: 'Sorten auswählen' });
    const historyKeys = () => Object.keys(window.history.state ?? {}).sort();
    const entryKeys = ['openFarmPlannerPublicCropLibrary', 'openFarmPlannerPublicCropLibraryDetail', 'page'];

    await user.click(await screen.findByRole('option', { name: 'Tomate' }));
    await waitFor(() => expect(historyKeys()).toEqual(entryKeys));
    await user.click(await screen.findByRole('button', { name: 'Kultur importieren', exact: true }));
    expect(varietyDialog()).toBeInTheDocument();
    await waitFor(() => expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibraryStackedDialog'));

    // Closing it with its own button consumes its entry and keeps the entry step.
    await user.click(screen.getByRole('button', { name: 'Schließen' }));
    await waitFor(() => expect(varietyDialog()).not.toBeInTheDocument());
    await waitFor(() => expect(historyKeys()).toEqual(entryKeys));
    expect(screen.getByRole('heading', { level: 6, name: 'Tomate' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Kultur importieren', exact: true }));
    await waitFor(() => expect(window.history.state).toHaveProperty('openFarmPlannerPublicCropLibraryStackedDialog'));
    act(() => {
      window.history.back();
    });

    await waitFor(() => expect(varietyDialog()).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 6, name: 'Tomate' })).toBeInTheDocument();
    expect(historyKeys()).toEqual(entryKeys);

    act(() => {
      window.history.back();
    });
    const selectedResult = await screen.findByRole('option', { name: 'Tomate' });
    await waitFor(() => expect(selectedResult).toHaveFocus());
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('shows the community contribution empty state on mobile when the library is empty', async () => {
    renderDialog(
      {
        open: true,
        loading: false,
        error: null,
        crops: [],
        importingId: null,
        onClose: vi.fn(),
        onSearch: vi.fn(),
        onImport: vi.fn(),
      },
    );

    await screen.findByRole('dialog');

    expect(screen.getByText('Noch keine öffentlichen Kulturen vorhanden')).toBeInTheDocument();
    expect(screen.getByText(/Die Kulturbibliothek lebt von den Beiträgen der Community/)).toBeInTheDocument();
  });

  it('keeps the mobile Cancel and library link row pinned below import actions across import completion and closes while reloading (#2944)', async () => {
    const onClose = vi.fn();
    const linkedCrop: PublicCrop = {
      ...crop,
      project_import_status: {
        crop_id: 1904,
        crop_name: 'Tomate (Roma)',
        is_modified_from_source: false,
        is_up_to_date: true,
      },
    };
    const baseProps = {
      open: true,
      loading: false,
      error: null,
      importingId: null as number | null,
      initialSelectedId: crop.id,
      onClose,
      onSearch: vi.fn(),
      onImport: vi.fn(),
    };

    const view = renderDialog({ ...baseProps, crops: [crop] });
    const actionsBefore = (await screen.findByRole('button', { name: 'Abbrechen' })).closest('.MuiDialogActions-root') as HTMLElement;
    const assertPinnedBottomRow = (actions: HTMLElement) => {
      expect(actions).not.toHaveClass('MuiDialogActions-spacing');
      const children = Array.from(actions.children);
      expect(children.at(-2)).toHaveTextContent('Kulturbibliothek öffnen');
      expect(children.at(-1)).toHaveTextContent('Abbrechen');
    };
    assertPinnedBottomRow(actionsBefore);
    expect(within(actionsBefore).getByRole('button', { name: 'Importieren und verknüpfen' })).toBeVisible();

    // During import, the primary action shortens to "Importiere..." above the pinned row.
    view.rerender(
      <MemoryRouter>
        <PublicCropLibraryDialog {...baseProps} crops={[crop]} importingId={crop.id} />
      </MemoryRouter>,
    );
    const actionsDuring = screen.getByRole('button', { name: 'Abbrechen' }).closest('.MuiDialogActions-root') as HTMLElement;
    assertPinnedBottomRow(actionsDuring);
    expect(within(actionsDuring).getByRole('button', { name: 'Importiere…' })).toBeDisabled();

    // Right after import completes while the library list reloads, the import
    // button disappears above the pinned row and Cancel still closes cleanly.
    view.rerender(
      <MemoryRouter>
        <PublicCropLibraryDialog {...baseProps} crops={[linkedCrop]} loading importingId={null} />
      </MemoryRouter>,
    );
    const actionsAfter = screen.getByRole('button', { name: 'Abbrechen' }).closest('.MuiDialogActions-root') as HTMLElement;
    assertPinnedBottomRow(actionsAfter);
    expect(within(actionsAfter).queryByRole('button', { name: /Importier/ })).not.toBeInTheDocument();

    await userEvent.click(within(actionsAfter).getByRole('button', { name: 'Abbrechen' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('matches species synonyms, plant families, and EPPO codes in the import dialog (#3312)', async () => {
    mockDesktopViewport();
    const user = userEvent.setup();
    const libraryCrops: PublicCrop[] = [
      {
        id: 101,
        status: 'published',
        name: 'Carrot',
        variety: '',
        crop_species: 1001,
        display_name: 'Karotte',
        crop_species_name: 'Karotte',
        crop_species_search_names: ['Karotte', 'Möhre', 'Mohrrübe', 'Carrot', 'Daucus carota'],
        crop_family: 'Apiaceae',
        crop_family_display_name: 'Doldenblütler',
        eppo_code: 'DAUCA',
        version: 1,
      },
      {
        id: 102,
        status: 'published',
        name: 'Carrot',
        variety: 'Nantaise',
        crop_species: 1001,
        display_name: 'Karotte',
        crop_species_name: 'Karotte',
        crop_species_search_names: ['Karotte', 'Möhre', 'Mohrrübe', 'Carrot', 'Daucus carota'],
        eppo_code: 'DAUCA',
        version: 1,
      },
      {
        id: 103,
        status: 'published',
        name: 'Cauliflower',
        variety: '',
        crop_species: 1002,
        display_name: 'Karfiol',
        crop_species_name: 'Karfiol',
        crop_species_search_names: ['Karfiol', 'Blumenkohl', 'Cauliflower'],
        crop_family: 'Brassicaceae',
        crop_family_display_name: 'Kreuzblütler',
        eppo_code: 'BRSOK',
        version: 1,
      },
      {
        id: 104,
        status: 'published',
        name: 'Beetroot',
        variety: '',
        crop_species: 1003,
        display_name: 'Rote Rübe',
        crop_species_name: 'Rote Rübe',
        crop_species_search_names: ['Rote Rübe', 'Rote Bete', 'Randen', 'Beetroot'],
        crop_family: 'Amaranthaceae',
        crop_family_display_name: 'Fuchsschwanzgewächse',
        eppo_code: 'BEAVA',
        version: 1,
      },
      {
        id: 105,
        status: 'published',
        name: 'Leek',
        variety: '',
        crop_species: 1004,
        display_name: 'Lauch',
        crop_species_name: 'Lauch',
        crop_species_search_names: ['Lauch', 'Porree', 'Leek'],
        crop_family: 'Amaryllidaceae',
        crop_family_display_name: 'Amaryllisgewächse',
        eppo_code: 'ALLPO',
        version: 1,
      },
    ];

    renderDialog({
      open: true,
      loading: false,
      error: null,
      crops: libraryCrops,
      importingId: null,
      onClose: vi.fn(),
      onSearch: vi.fn(),
      onImport: vi.fn(),
    });

    const searchInput = await screen.findByLabelText('Kulturen suchen');

    for (const [term, expectedLabel] of [
      ['Möhre', 'Karotte, Synonym: Möhre'],
      ['Blumenkohl', 'Karfiol, Synonym: Blumenkohl'],
      ['Rote Bete', 'Rote Rübe, Synonym: Rote Bete'],
      ['Porree', 'Lauch, Synonym: Porree'],
      ['Apiaceae', 'Karotte'],
      ['Doldenblütler', 'Karotte'],
      ['DAUCA', 'Karotte'],
      ['allpo', 'Lauch'],
    ] as const) {
      await user.clear(searchInput);
      await user.type(searchInput, term);
      expect(await screen.findByRole('option', { name: expectedLabel })).toBeInTheDocument();
      if (expectedLabel.startsWith('Karotte')) {
        expect(screen.getByRole('option', { name: 'Karotte (Nantaise)' })).toBeInTheDocument();
      }
      expect(screen.queryByText('Keine öffentlichen Kulturen gefunden.')).not.toBeInTheDocument();
    }

    await user.clear(searchInput);
    await user.type(searchInput, 'UnbekannteKulturXYZ');
    expect(screen.getByText('Keine öffentlichen Kulturen gefunden.')).toBeInTheDocument();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
  });

  it('finds accented names without accents, marks them and hands the text to the full library (#3456)', async () => {
    mockDesktopViewport();
    const user = userEvent.setup();
    const beetroot: PublicCrop = {
      id: 104, status: 'published', name: 'Beetroot', variety: '', crop_species: 1003, display_name: 'Rote Rübe',
      crop_species_name: 'Rote Rübe', crop_species_search_names: ['Rote Rübe', 'Beetroot'], version: 1,
    };
    renderDialog({
      open: true, loading: false, error: null, crops: [beetroot, lettuceCrop], importingId: null,
      onClose: vi.fn(), onSearch: vi.fn(), onImport: vi.fn(),
    });
    const link = await screen.findByRole('link', { name: 'Kulturbibliothek öffnen' });
    expect(link).toHaveAttribute('href', '/app/crop-library');

    await user.type(screen.getByLabelText('Kulturen suchen'), 'rube');

    const row = screen.getByRole('option', { name: 'Rote Rübe' });
    expect(within(row).getByText('Rübe').tagName).toBe('MARK');
    expect(screen.queryByRole('option', { name: /Salat/ })).not.toBeInTheDocument();
    expect(link).toHaveAttribute('href', '/app/crop-library?q=rube');
  });

  it.each([['desktop', mockDesktopViewport], ['phone', mockMobileViewport]])(
    'does not call the library empty after a search without hits on %s (#3456)',
    async (_name, mockViewport) => {
      mockViewport();
      const user = userEvent.setup();
      renderDialog({
        open: true, loading: false, error: null, crops: [], importingId: null,
        onClose: vi.fn(), onSearch: vi.fn(), onImport: vi.fn(),
      });
      await screen.findByRole('dialog');
      expect(screen.getAllByText('Noch keine öffentlichen Kulturen vorhanden').length).toBeGreaterThan(0);

      await user.type(screen.getByLabelText('Kulturen suchen'), 'Gibtesnicht');

      expect(screen.queryByText('Noch keine öffentlichen Kulturen vorhanden')).not.toBeInTheDocument();
      expect(screen.getByText(/öffentlichen Kulturen gefunden\.$/)).toBeInTheDocument();
    },
  );

  it('returns from the phone detail step to the result list on a new search and keeps input focus (#3312)', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSearch = vi.fn();
    const kohlrabi: PublicCrop = {
      id: 201,
      status: 'published',
      name: 'Kohlrabi',
      variety: '',
      crop_species: 2001,
      display_name: 'Kohlrabi',
      crop_species_search_names: ['Kohlrabi'],
      version: 1,
    };
    const spinach: PublicCrop = {
      id: 202,
      status: 'published',
      name: 'Spinat',
      variety: '',
      crop_species: 2002,
      display_name: 'Spinat',
      crop_species_search_names: ['Spinat', 'Spinach'],
      version: 1,
    };

    renderDialog({
      open: true,
      loading: false,
      error: null,
      crops: [kohlrabi, spinach],
      importingId: null,
      onClose,
      onSearch,
      onImport: vi.fn(),
    });

    const searchInput = await screen.findByLabelText('Kulturen suchen');
    await user.type(searchInput, 'Kohlrabi');
    await user.click(await screen.findByRole('option', { name: 'Kohlrabi' }));

    expect(screen.getByRole('heading', { level: 6, name: 'Kohlrabi' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Zurück zur Liste' })).toBeInTheDocument();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    await waitFor(() => expect(window.history.state).toMatchObject({
      openFarmPlannerPublicCropLibrary: expect.any(String),
      openFarmPlannerPublicCropLibraryDetail: expect.any(String),
    }));

    await user.clear(searchInput);
    await user.type(searchInput, 'Spinat');

    expect(await screen.findByRole('option', { name: 'Spinat' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zurück zur Liste' })).not.toBeInTheDocument();
    expect(screen.queryByText('Die Kulturbibliothek wächst mit der Community')).not.toBeInTheDocument();
    expect(searchInput).toHaveFocus();
    expect(searchInput).toHaveValue('Spinat');
    expect(onSearch).toHaveBeenLastCalledWith('Spinat');
    await waitFor(() => expect(window.history.state).not.toHaveProperty('openFarmPlannerPublicCropLibraryDetail'));
    expect(window.history.state).toMatchObject({ openFarmPlannerPublicCropLibrary: expect.any(String) });

    act(() => {
      window.history.back();
    });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it('returns to the full list when clearing the search from a phone detail step and shows no-results on unmatched queries (#3312)', async () => {
    const user = userEvent.setup();
    const kohlrabi: PublicCrop = {
      id: 201,
      status: 'published',
      name: 'Kohlrabi',
      variety: '',
      crop_species: 2001,
      display_name: 'Kohlrabi',
      crop_species_search_names: ['Kohlrabi'],
      version: 1,
    };
    const spinach: PublicCrop = {
      id: 202,
      status: 'published',
      name: 'Spinat',
      variety: '',
      crop_species: 2002,
      display_name: 'Spinat',
      crop_species_search_names: ['Spinat'],
      version: 1,
    };

    const props = {
      open: true,
      loading: false,
      error: null,
      crops: [kohlrabi, spinach],
      importingId: null,
      onClose: vi.fn(),
      onSearch: vi.fn(),
      onImport: vi.fn(),
    };
    const view = renderDialog(props);

    const searchInput = await screen.findByLabelText('Kulturen suchen');
    await user.type(searchInput, 'Kohlrabi');
    await user.click(await screen.findByRole('option', { name: 'Kohlrabi' }));
    expect(screen.getByRole('button', { name: 'Zurück zur Liste' })).toBeInTheDocument();

    // Clearing the search returns immediately to the full result list without stealing focus.
    await user.clear(searchInput);
    expect(await screen.findByRole('option', { name: 'Kohlrabi' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Spinat' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zurück zur Liste' })).not.toBeInTheDocument();
    expect(searchInput).toHaveFocus();

    // Typing an unmatched search from a detail step shows the no-results message (even once the server returns []).
    await user.click(screen.getByRole('option', { name: 'Spinat' }));
    expect(screen.getByRole('button', { name: 'Zurück zur Liste' })).toBeInTheDocument();
    await user.type(searchInput, 'KeineTrefferXYZ');
    view.rerender(<MemoryRouter><PublicCropLibraryDialog {...props} crops={[]} /></MemoryRouter>);

    expect(await screen.findByText('Keine passende öffentliche Kultur gefunden')).toBeInTheDocument();
    expect(screen.getByText('Keine öffentlichen Kulturen gefunden.')).toBeInTheDocument();
    expect(screen.queryByText('Noch keine öffentlichen Kulturen vorhanden')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zurück zur Liste' })).not.toBeInTheDocument();
    expect(searchInput).toHaveFocus();
  });

  it('keeps the desktop split view unchanged when searching after selecting a crop (#3312)', async () => {
    mockDesktopViewport();
    const user = userEvent.setup();
    renderDialog({
      open: true,
      loading: false,
      error: null,
      crops: [crop, lettuceCrop],
      importingId: null,
      onClose: vi.fn(),
      onSearch: vi.fn(),
      onImport: vi.fn(),
    });

    await user.click(await screen.findByRole('option', { name: 'Tomate' }));
    expect(screen.getByRole('heading', { level: 6, name: 'Tomate (Roma)' })).toBeInTheDocument();

    const searchInput = screen.getByLabelText('Kulturen suchen');
    await user.type(searchInput, 'Salat');

    expect(screen.getByRole('listbox')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Salat' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Zurück zur Liste' })).not.toBeInTheDocument();
    expect(searchInput).toHaveFocus();
  });
});
