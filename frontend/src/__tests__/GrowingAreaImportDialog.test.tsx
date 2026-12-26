import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { GrowingAreaImportDialog } from '../components/hierarchy/GrowingAreaImportDialog';
import { growingAreaImportAPI } from '../api/api';
import { buildGrowingAreaTemplateFile } from '../components/hierarchy/growingAreaExchange';
import i18n, { loadLanguages } from '../i18n/config';

vi.mock('../api/api', async () => {
  const actual = await vi.importActual<typeof import('../api/api')>('../api/api');
  return {
    ...actual,
    growingAreaImportAPI: {
      preview: vi.fn(),
      apply: vi.fn(),
    },
  };
});

function textFile(name: string, content: string): File {
  const file = new File([content], name);
  Object.defineProperty(file, 'arrayBuffer', { value: async () => new TextEncoder().encode(content).buffer });
  Object.defineProperty(file, 'text', { value: async () => content });
  return file;
}

describe('GrowingAreaImportDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await loadLanguages(['de']);
    await i18n.changeLanguage('de');
  });

  it('shows target project, effective season, templates (ODS first), preview counts and applies import', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onImported = vi.fn().mockResolvedValue(undefined);
    const previewMock = vi.mocked(growingAreaImportAPI.preview);
    const applyMock = vi.mocked(growingAreaImportAPI.apply);

    previewMock.mockResolvedValue({
      data: {
        project: { id: 5, name: 'Hof Sonnenacker' },
        season: { id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' },
        view_date: '2026-01-01',
        summary: {
          total: 2,
          create: 1,
          skip: 1,
          conflict: 0,
          error: 0,
          locations_to_create: 0,
          fields_to_create: 0,
          beds_to_create: 1,
        },
        can_apply: true,
        items: [
          {
            index: 0,
            type: 'location',
            name: 'Hof Nord',
            location: 'Hof Nord',
            field: null,
            bed: null,
            status: 'skip',
            matched_id: 1,
            source_sheet: 'Anbauflächen',
            source_row: 2,
            conflicts: [],
            errors: [],
          },
          {
            index: 1,
            type: 'bed',
            name: 'Beet 1',
            location: 'Hof Nord',
            field: 'Parzelle A',
            bed: 'Beet 1',
            status: 'create',
            matched_id: null,
            source_sheet: 'Anbauflächen',
            source_row: 3,
            conflicts: [],
            errors: [],
          },
        ],
      },
    } as never);

    applyMock.mockResolvedValue({
      data: {
        source: 'growing_area_import',
        batch_id: 42,
        created_count: 1,
        skipped_count: 1,
        location_count: 0,
        field_count: 0,
        bed_count: 1,
        season_label: '2026',
        created_ids: { locations: [], fields: [], beds: [99] },
        project: { id: 5, name: 'Hof Sonnenacker' },
        season: { id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' },
      },
    } as never);

    const { container } = render(
      <GrowingAreaImportDialog
        open
        projectId={5}
        projectName="Hof Sonnenacker"
        season={{ id: 9, label: '2026', start_date: '2026-01-01', end_date: '2026-12-31' }}
        onClose={onClose}
        onImported={onImported}
      />,
    );

    expect(screen.getByText(/Hof Sonnenacker/)).toBeInTheDocument();
    expect(screen.getByText(/2026/)).toBeInTheDocument();
    const templates = screen.getAllByRole('button', { name: /Vorlage mit Beispielen herunterladen$/ });
    expect(templates.map(button => button.textContent)).toEqual(['ODS', 'Excel', 'CSV', 'JSON']);
    for (const button of templates) expect(button).toHaveClass('MuiButton-text', 'MuiButton-sizeMedium');
    expect(screen.getByRole('button', { name: 'ODS: Vorlage mit Beispielen herunterladen' })).toBe(templates[0]);

    const t = i18n.getFixedT('de', ['hierarchy', 'locations', 'plantingPlans', 'crops', 'common']);
    const { content, filename } = buildGrowingAreaTemplateFile(t, 'json');
    const file = new File([content as string], filename, { type: 'application/json' });
    // Ensure jsdom File has arrayBuffer()
    if (!file.arrayBuffer) {
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(content as string).buffer,
      });
    }

    const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, file);

    await waitFor(() => {
      expect(previewMock).toHaveBeenCalledTimes(1);
    });
    const importButton = await screen.findByRole('button', { name: 'Importieren' });
    expect(importButton).toBeEnabled();
    await user.click(importButton);

    await waitFor(() => {
      expect(applyMock).toHaveBeenCalledTimes(1);
      expect(onImported).toHaveBeenCalledTimes(1);
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it('disables Import when conflicts or errors exist in preview', async () => {
    const user = userEvent.setup();
    vi.mocked(growingAreaImportAPI.preview).mockResolvedValue({
      data: {
        project: { id: 5, name: 'Hof Sonnenacker' },
        season: null,
        view_date: '2026-01-01',
        summary: {
          total: 1, create: 0, skip: 0, conflict: 1, error: 0,
          locations_to_create: 0, fields_to_create: 0, beds_to_create: 0,
        },
        can_apply: false,
        items: [
          {
            index: 0, type: 'location', name: 'Hof Nord', location: 'Hof Nord', field: null, bed: null,
            status: 'conflict', matched_id: 1, source_sheet: 'Anbauflächen', source_row: 2,
            conflicts: [{ code: 'field_conflict', field: 'notes', detail: 'Notes differ.' }],
            errors: [],
          },
        ],
      },
    } as never);

    const { container } = render(
      <GrowingAreaImportDialog
        open
        projectId={5}
        projectName="Hof Sonnenacker"
        season={null}
        onClose={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    const t = i18n.getFixedT('de', ['hierarchy', 'locations', 'plantingPlans', 'crops', 'common']);
    const { content, filename } = buildGrowingAreaTemplateFile(t, 'json');
    const file = new File([content as string], filename, { type: 'application/json' });
    if (!file.arrayBuffer) {
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(content as string).buffer,
      });
    }
    const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(input, file);

    const importButton = await screen.findByRole('button', { name: 'Importieren' });
    expect(importButton).toBeDisabled();
    expect(screen.getByText(/Konflikte mit bestehenden Flächen/)).toBeInTheDocument();
  });

  describe('replacing the untouched default location', () => {
    const previewWith = (replaceable: { id: number; name: string } | null, canApply = true) => ({
      data: {
        project: { id: 5, name: 'Hof Sonnenacker' },
        season: null,
        view_date: '2026-01-01',
        summary: {
          total: 1, create: 1, skip: 0, conflict: 0, error: 0,
          locations_to_create: 1, fields_to_create: 0, beds_to_create: 0,
        },
        can_apply: canApply,
        replaceable_default_location: replaceable,
        items: [
          {
            index: 0, type: 'location', name: 'Nordhof', location: 'Nordhof', field: null, bed: null,
            status: 'create', matched_id: null, source_sheet: null, source_row: 1,
            conflicts: [], errors: [],
          },
        ],
      },
    });

    const openPreview = async (replaceable: { id: number; name: string } | null, canApply = true) => {
      const user = userEvent.setup();
      vi.mocked(growingAreaImportAPI.preview).mockResolvedValue(previewWith(replaceable, canApply) as never);
      vi.mocked(growingAreaImportAPI.apply).mockResolvedValue({
        data: { created_count: 1, skipped_count: 0, replaced_default_location: replaceable },
      } as never);
      const onImported = vi.fn().mockResolvedValue(undefined);
      const { container } = render(
        <GrowingAreaImportDialog
          open
          projectId={5}
          projectName="Hof Sonnenacker"
          season={null}
          onClose={vi.fn()}
          onImported={onImported}
        />,
      );
      const content = JSON.stringify({
        format: 'openfarmplanner.growing_areas',
        schema_version: 1,
        areas: [{ type: 'location', name: 'Nordhof' }],
      });
      const file = new File([content], 'areas.json', { type: 'application/json' });
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(content).buffer,
      });
      const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
      await user.upload(input, file);
      await waitFor(() => expect(growingAreaImportAPI.preview).toHaveBeenCalledTimes(1));
      return { user, onImported };
    };

    it('shows the line with a checked, labelled checkbox and sends the location id on apply', async () => {
      const { user, onImported } = await openPreview({ id: 11, name: 'Hof Sonnenacker' });
      const checkbox = await screen.findByRole('checkbox', {
        name: 'Der leere Standort ‚Hof Sonnenacker‘ wird durch die Standorte aus der Datei ersetzt.',
      });
      expect(checkbox).toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Importieren' }));
      await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
      expect(vi.mocked(growingAreaImportAPI.apply).mock.calls[0][0]).toMatchObject({
        replace_default_location_id: 11,
      });
    });

    it('toggles with the keyboard and keeps the location when unchecked', async () => {
      const { user, onImported } = await openPreview({ id: 11, name: 'Hof Sonnenacker' });
      const checkbox = await screen.findByRole('checkbox');
      checkbox.focus();
      await user.keyboard(' ');
      expect(checkbox).not.toBeChecked();
      await user.click(screen.getByRole('button', { name: 'Importieren' }));
      await waitFor(() => expect(onImported).toHaveBeenCalledTimes(1));
      expect(vi.mocked(growingAreaImportAPI.apply).mock.calls[0][0].replace_default_location_id).toBeNull();
    });

    it('shows no line when the preview offers no replacement', async () => {
      await openPreview(null);
      await screen.findByRole('button', { name: 'Importieren' });
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });
  });

  it('shows the chosen file row with accessible "Andere Datei wählen", replaces file on re-select, and keeps two footer actions (#2840)', async () => {
    const user = userEvent.setup();
    const previewMock = vi.mocked(growingAreaImportAPI.preview);

    const makePreview = (bedName: string) => ({
      data: {
        project: { id: 5, name: 'Hof Sonnenacker' },
        season: null,
        view_date: '2026-01-01',
        summary: {
          total: 1, create: 1, skip: 0, conflict: 0, error: 0,
          locations_to_create: 0, fields_to_create: 0, beds_to_create: 1,
        },
        can_apply: true,
        items: [
          {
            index: 0, type: 'bed', name: bedName, location: 'Hof Nord', field: 'Parzelle A', bed: bedName,
            status: 'create', matched_id: null, source_sheet: null, source_row: 1,
            conflicts: [], errors: [],
          },
        ],
      },
    });

    previewMock
      .mockResolvedValueOnce(makePreview('Beet 1') as never)
      .mockResolvedValueOnce(makePreview('Beet 99') as never);

    const { container } = render(
      <GrowingAreaImportDialog
        open
        projectId={5}
        projectName="Hof Sonnenacker"
        season={null}
        onClose={vi.fn()}
        onImported={vi.fn()}
      />,
    );

    const makeJsonFile = (name: string) => {
      const content = JSON.stringify({
        format: 'openfarmplanner.growing_areas',
        schema_version: 1,
        areas: [{ type: 'location', name: 'Hof Nord' }],
      });
      const file = new File([content], name, { type: 'application/json' });
      Object.defineProperty(file, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(content).buffer,
      });
      return file;
    };

    const firstInput = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(firstInput, makeJsonFile('flaechen-erste-datei.json'));
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(1));

    expect(screen.getByTestId('import-preview-file-name')).toHaveTextContent('flaechen-erste-datei.json');
    const chooseAnotherBtn = screen.getByRole('button', { name: 'Andere Datei wählen' });
    expect(chooseAnotherBtn).toHaveTextContent('Andere Datei');

    // Footer has only Abbrechen (text) and Importieren (contained).
    const footer = screen.getByTestId('import-dialog-actions');
    const footerButtons = Array.from(footer.querySelectorAll('button'));
    expect(footerButtons).toHaveLength(2);
    expect(footerButtons[0]).toHaveTextContent('Abbrechen');
    expect(footerButtons[0]).toHaveClass('MuiButton-text');
    expect(footerButtons[1]).toHaveTextContent('Importieren');
    expect(footerButtons[1]).toHaveClass('MuiButton-contained');

    // Choosing another file returns to file selection and replaces preview and file name.
    await user.click(chooseAnotherBtn);
    expect(screen.queryByTestId('import-preview-file-row')).not.toBeInTheDocument();

    const secondInput = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(secondInput, makeJsonFile('flaechen-zweite-datei.json'));
    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(2));

    expect(screen.getByTestId('import-preview-file-name')).toHaveTextContent('flaechen-zweite-datei.json');
    expect(screen.getByText(/Beet 99/)).toBeInTheDocument();
  });

  it.each([
    [
      'anbauplaene.json',
      '{"format":"openfarmplanner.planting_plans","plans":[]}',
      'Diese Datei enthält Anbaupläne, keine Anbauflächen.',
      'Importiere sie auf der Seite „Anbaupläne“.',
    ],
    [
      'anbauplaene.csv',
      'Saison,Beet,Kultur\n2026,Beet 1,Karotte\n',
      'Diese Datei enthält Anbaupläne, keine Anbauflächen.',
      'Importiere sie auf der Seite „Anbaupläne“.',
    ],
    [
      'projekt.csv',
      'Tabellenblatt,Bereichsschlüssel,Spalte,Überschrift,Feldschlüssel\nx,project,1,ID,id\ny,planting_plan,1,ID,id\n',
      'Diese Datei ist ein Projektexport und kann nicht importiert werden.',
      'Exportiere stattdessen Anbauflächen, Kulturen oder Anbaupläne einzeln.',
    ],
  ])('explains %s from elsewhere and clears the message for the next file', async (name, content, title, hint) => {
    const user = userEvent.setup();
    vi.mocked(growingAreaImportAPI.preview).mockReturnValue(new Promise(() => {}));
    const { container } = render(
      <GrowingAreaImportDialog open projectId={5} onClose={vi.fn()} onImported={vi.fn()} />,
    );
    const input = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;

    await user.upload(input, textFile(name, content));
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(hint)).toBeInTheDocument();
    expect(screen.queryByText(/openfarmplanner\./)).not.toBeInTheDocument();
    expect(screen.queryByText(/nicht vollständig/)).not.toBeInTheDocument();
    expect(growingAreaImportAPI.preview).not.toHaveBeenCalled();

    const corrected = container.ownerDocument.querySelector('input[type="file"]') as HTMLInputElement;
    await user.upload(corrected, textFile('flaechen.csv', 'Standort\nHof Nord\n'));
    await waitFor(() => expect(growingAreaImportAPI.preview).toHaveBeenCalled());
    expect(screen.queryByText(title)).not.toBeInTheDocument();
  });
});
