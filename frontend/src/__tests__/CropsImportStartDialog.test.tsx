import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '@mui/material/styles';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CropsImportStartDialog } from '../pages/CropsImportStartDialog';
import { downloadCropImportTemplate } from '../crops/importTemplate';
import { getLocalizedCropColumns } from '../crops/spreadsheetColumns';
import i18n from '../i18n';
import theme from '../theme';

/** The app theme's `primary.main`, which the zone takes on while dragging. */
const PRIMARY_COLOR = 'rgb(37, 111, 42)';
/** How jsdom reports `transparent`, which the zone sits at while idle. */
const TRANSPARENT = 'rgba(0, 0, 0, 0)';

vi.mock('../crops/importTemplate', () => ({ downloadCropImportTemplate: vi.fn() }));

const t = i18n.getFixedT('de', 'crops') as unknown as (
  key: string,
  options?: Record<string, unknown>,
) => string;

const renderDialog = ({ open = true, preparing = false }: { open?: boolean; preparing?: boolean } = {}) => {
  const onClose = vi.fn();
  const onFileSelected = vi.fn();
  const view = render(
    <ThemeProvider theme={theme}>
      <CropsImportStartDialog
        open={open}
        onClose={onClose}
        onFileSelected={onFileSelected}
        preparing={preparing}
        t={t}
      />
    </ThemeProvider>,
  );
  return { ...view, onClose, onFileSelected };
};

const fileInput = (): HTMLInputElement =>
  document.querySelector('input[type="file"]') as HTMLInputElement;

/** The whole dashed panel is the drop target; the input sits in its content wrapper. */
const dropZone = (): HTMLElement => fileInput().parentElement?.parentElement as HTMLElement;

const selectButton = (): HTMLElement => screen.getByRole('button', { name: 'Datei auswählen' });

const spreadsheet = (name = 'kulturen.xlsx'): File =>
  new File(['content'], name, {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });

/**
 * The first step of the crops import: pick a file. Parsing, preview and the
 * actual import live in `useCropImportExport`, which has its own suite, so this
 * dialog's whole job is to hand a `File` to its caller -- and the three ways it
 * can fail to are what is covered here: not opening the picker, not reporting a
 * drop, and not resetting the hidden input afterwards.
 *
 * One mutation stands: removing the select button's own `onClick` entirely. The
 * click then bubbles to the zone, which opens the picker anyway, so the button's
 * handler is redundant *as long as* it keeps its `stopPropagation` -- dropping
 * only that half asks the browser for a file twice, and is caught.
 */
describe('CropsImportStartDialog', () => {
  beforeEach(() => vi.mocked(downloadCropImportTemplate).mockReset());
  describe('what it shows', () => {
    it('offers file selection without language or replacement controls or hints', () => {
      renderDialog();
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      expect(screen.queryByText(/Sprache der Nachbarnotizen|Tabellennotizen werden|Notizen der genannten Nachbarn/)).not.toBeInTheDocument();
      expect(selectButton()).toBeInTheDocument();
    });

    it('marks template rows as examples and documents the canonical timing header', () => {
      renderDialog();
      expect(screen.getByText('Ersetze oder lösche die Beispielzeilen auf allen Datenblättern vor dem Import.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Welche Werte sind erlaubt?' }));
      expect(screen.getByText(/^Gilt für die Spalten .*Direktsaatfenster.*„Anbauart“ legt nur fest/)).toBeInTheDocument();
      expect(screen.getByText('„Erntedauer (Tage)“ zählt die Tage vom Erntebeginn bis zum Ernteende eines Anbauplans. '
        + 'Die üblichen Erntemonate oder Kalenderwochen gehören in „Erntefenster“.')).toBeInTheDocument();
      expect(screen.queryByText(/Aussaat Freiland/)).not.toBeInTheDocument();
    });

    it('titles itself and names the supported formats', () => {
      renderDialog();
      expect(screen.getByText('Kulturen importieren')).toBeInTheDocument();
      expect(
        screen.getByText('Unterstützte Formate: OpenDocument (.ods), Excel (.xlsx), CSV (.csv oder .zip), JSON'),
      ).toBeInTheDocument();
    });

    it('renders nothing while closed', () => {
      renderDialog({ open: false });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(fileInput()).toBeNull();
    });

    /** The dialog's accept list has to match the formats it advertises. */
    it('accepts exactly the formats it advertises', () => {
      renderDialog();
      expect(fileInput()).toHaveAttribute('accept', '.json,.csv,.zip,.xlsx,.ods');
    });

    it('keeps the file input out of the layout', () => {
      renderDialog();
      expect(fileInput().style.display).toBe('none');
    });

    it('closes on its own close button', async () => {
      const user = userEvent.setup();
      const { onClose, onFileSelected } = renderDialog();
      await user.click(screen.getByRole('button', { name: 'Schließen' }));
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onFileSelected).not.toHaveBeenCalled();
    });

    it('closes on Escape', async () => {
      const user = userEvent.setup();
      const { onClose } = renderDialog();
      await user.keyboard('{Escape}');
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe('opening the file picker', () => {
    it('opens it from anywhere in the drop zone', async () => {
      const user = userEvent.setup();
      renderDialog();
      const click = vi.spyOn(fileInput(), 'click').mockImplementation(() => {});
      await user.click(dropZone());
      expect(click).toHaveBeenCalledTimes(1);
    });

    /**
     * The button sits inside the zone, which also opens the picker on click.
     * Without `stopPropagation` both handlers would run and the browser would
     * be asked for a file twice.
     */
    it('opens it exactly once from the button inside the zone', async () => {
      const user = userEvent.setup();
      renderDialog();
      const click = vi.spyOn(fileInput(), 'click').mockImplementation(() => {});
      await user.click(selectButton());
      expect(click).toHaveBeenCalledTimes(1);
    });
  });

  describe('picking a file', () => {
    it('hands the chosen file to the caller', async () => {
      const user = userEvent.setup();
      const { onFileSelected } = renderDialog();
      const file = spreadsheet();
      await user.upload(fileInput(), file);
      expect(onFileSelected).toHaveBeenCalledExactlyOnceWith(file);
    });

    /**
     * The input is cleared after every pick, so choosing the same file again
     * still fires a `change` event. Without it a user who fixes a spreadsheet
     * and re-picks it sees nothing happen.
     */
    it('clears the input so the same file can be picked again', async () => {
      const user = userEvent.setup();
      const { onFileSelected } = renderDialog();
      const file = spreadsheet();

      await user.upload(fileInput(), file);
      expect(fileInput().value).toBe('');

      await user.upload(fileInput(), file);
      expect(onFileSelected).toHaveBeenCalledTimes(2);
    });

    it('reports nothing when the picker comes back empty', () => {
      const { onFileSelected } = renderDialog();
      fireEvent.change(fileInput(), { target: { files: [] } });
      expect(onFileSelected).not.toHaveBeenCalled();
    });

    it('does not close itself -- the caller moves on to the preview', async () => {
      const user = userEvent.setup();
      const { onClose } = renderDialog();
      await user.upload(fileInput(), spreadsheet());
      expect(onClose).not.toHaveBeenCalled();
    });
  });

  describe('dropping a file', () => {
    const drop = (files: File[]): void => {
      fireEvent.drop(dropZone(), { dataTransfer: { files } });
    };

    it('hands a dropped file to the caller', () => {
      const { onFileSelected } = renderDialog();
      const file = spreadsheet();
      drop([file]);
      expect(onFileSelected).toHaveBeenCalledExactlyOnceWith(file);
    });

    it('takes the first of several dropped files', () => {
      const { onFileSelected } = renderDialog();
      const first = spreadsheet('erste.xlsx');
      drop([first, spreadsheet('zweite.xlsx')]);
      expect(onFileSelected).toHaveBeenCalledExactlyOnceWith(first);
    });

    it('reports nothing for a drop that carries no file', () => {
      const { onFileSelected } = renderDialog();
      drop([]);
      expect(onFileSelected).not.toHaveBeenCalled();
    });

    /**
     * Without `preventDefault` the browser navigates away to the dropped file
     * and the half-finished import is gone.
     */
    it('keeps the browser from opening the file itself', () => {
      renderDialog();
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { files: [spreadsheet()] } });
      const notCancelled = fireEvent(dropZone(), event);
      expect(notCancelled).toBe(false);
    });
  });

  describe('while the chosen file is being prepared', () => {
    it('says so in the drop zone and keeps the zone in place', () => {
      renderDialog({ preparing: true });

      expect(screen.getByRole('status')).toHaveTextContent('Importvorschau wird vorbereitet…');
      expect(dropZone()).toHaveAttribute('aria-busy', 'true');
      expect(fileInput()).toBeDisabled();
    });

    it('accepts no other file', () => {
      const { onFileSelected } = renderDialog({ preparing: true });

      fireEvent.drop(dropZone(), { dataTransfer: { files: [spreadsheet()] } });
      fireEvent.change(fileInput(), { target: { files: [spreadsheet()] } });

      expect(onFileSelected).not.toHaveBeenCalled();
    });

    it('cannot be closed half-way', () => {
      renderDialog({ preparing: true });

      expect(screen.getByRole('button', { name: 'Schließen' })).toBeDisabled();
    });
  });

  describe('while a file is dragged over it', () => {
    /**
     * Both colours are named rather than just compared against each other. An
     * earlier version of these tests asserted only that the border "changed"
     * and that the background was not `'transparent'` -- which jsdom reports as
     * `rgba(0, 0, 0, 0)`, so that half passed whatever the component did.
     */
    const zoneStyle = (): CSSStyleDeclaration => window.getComputedStyle(dropZone());

    it('sits unhighlighted to begin with', () => {
      renderDialog();
      expect(zoneStyle().borderColor).not.toBe(PRIMARY_COLOR);
      expect(zoneStyle().backgroundColor).toBe(TRANSPARENT);
    });

    it('highlights the zone', () => {
      renderDialog();
      fireEvent.dragOver(dropZone());
      expect(zoneStyle().borderColor).toBe(PRIMARY_COLOR);
      expect(zoneStyle().backgroundColor).not.toBe(TRANSPARENT);
    });

    it('drops the highlight again when the pointer leaves', () => {
      renderDialog();
      fireEvent.dragOver(dropZone());
      expect(zoneStyle().borderColor).toBe(PRIMARY_COLOR);

      fireEvent.dragLeave(dropZone());
      expect(zoneStyle().borderColor).not.toBe(PRIMARY_COLOR);
      expect(zoneStyle().backgroundColor).toBe(TRANSPARENT);
    });

    /**
     * A drop leaves the zone highlighted unless the state is reset, and the
     * dialog stays mounted through the preview step that follows.
     */
    it('drops the highlight after a drop', () => {
      renderDialog();
      fireEvent.dragOver(dropZone());
      fireEvent.drop(dropZone(), { dataTransfer: { files: [spreadsheet()] } });
      expect(zoneStyle().borderColor).not.toBe(PRIMARY_COLOR);
      expect(zoneStyle().backgroundColor).toBe(TRANSPARENT);
    });

    /** Without this the browser refuses the drop and nothing is ever handed over. */
    it('accepts the drag, rather than letting the browser refuse it', () => {
      renderDialog();
      const event = new Event('dragover', { bubbles: true, cancelable: true });
      const notCancelled = fireEvent(dropZone(), event);
      expect(notCancelled).toBe(false);
    });
  });

  describe('format help', () => {
    it('keeps both download choices disabled while catalog data is loading', async () => {
      let finishDownload = () => {};
      vi.mocked(downloadCropImportTemplate).mockReturnValueOnce(new Promise<void>(resolve => { finishDownload = resolve; }));
      renderDialog();
      const ods = screen.getByRole('button', { name: 'ODS: Vorlage mit Beispielen herunterladen' });
      const xlsx = screen.getByRole('button', { name: 'Excel: Vorlage mit Beispielen herunterladen' });
      await userEvent.click(ods);
      expect(ods).toBeDisabled();
      expect(xlsx).toBeDisabled();
      await act(async () => { finishDownload(); });
      await waitFor(() => expect(ods).toBeEnabled());
      expect(xlsx).toBeEnabled();
    });

    it('shows a localized download error and retries the requested format', async () => {
      vi.mocked(downloadCropImportTemplate).mockRejectedValueOnce(new Error('network details')).mockResolvedValueOnce(undefined);
      renderDialog();
      await userEvent.click(screen.getByRole('button', { name: 'Excel: Vorlage mit Beispielen herunterladen' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('Die Vorlage konnte nicht geladen werden.');
      expect(screen.queryByText('network details')).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: i18n.getFixedT('de', 'common')('runtime.retryAction') }));
      await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
      expect(downloadCropImportTemplate).toHaveBeenNthCalledWith(2, t, 'xlsx');
    });

    it('downloads the template as OpenDocument, or as Excel on request', async () => {
      renderDialog();

      await userEvent.click(screen.getByRole('button', { name: 'ODS: Vorlage mit Beispielen herunterladen' }));
      await userEvent.click(screen.getByRole('button', { name: 'Excel: Vorlage mit Beispielen herunterladen' }));

      expect(downloadCropImportTemplate).toHaveBeenNthCalledWith(1, t, 'ods');
      expect(downloadCropImportTemplate).toHaveBeenNthCalledWith(2, t, 'xlsx');
    });

    it('keeps the allowed values collapsed until asked, then lists them', async () => {
      renderDialog();
      const toggle = screen.getByRole('button', { name: 'Welche Werte sind erlaubt?' });

      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByText('Starkzehrer', { exact: false })).not.toBeInTheDocument();

      await userEvent.click(toggle);

      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText('Schwachzehrer, Mittelzehrer, Starkzehrer')).toBeInTheDocument();
      expect(screen.getByText('Ist die Einheit „Korn / Pflanze“, sind nur ganze Zahlen möglich.')).toBeInTheDocument();
      expect(screen.getByText('Eine Zeile ohne „Sorte“ beschreibt die Kultur selbst.')).toBeInTheDocument();
      expect(screen.getByText(
        'Eine Zeile mit „Sorte“ gehört zu dieser Kultur. Alles, was du leer lässt '
        + '(z. B. „Nährstoffbedarf“ oder „Anbauart“), übernimmt sie von der Kultur.',
      )).toBeInTheDocument();
      expect(screen.getByText(/^Gilt für „Gute Nachbarn“ und „Schlechte Nachbarn“\./)).toBeInTheDocument();
    });

    it('explains the readable pest and disease cells, their sources and the legacy JSON column', async () => {
      renderDialog();
      await userEvent.click(screen.getByRole('button', { name: 'Welche Werte sind erlaubt?' }));

      expect(screen.getByRole('heading', { name: 'Schädlinge und Krankheiten' })).toBeInTheDocument();
      expect(screen.getByText(
        '„Schädlings- und Krankheitseinträge“: einzelne Namen, getrennt durch „; “, z. B. Synthetischer Beispieleintrag; '
        + '"Synthetischer Beispieleintrag; 2". Namen mit „;“ oder Anführungszeichen stehen in Anführungszeichen. '
        + 'Eine leere Zelle bedeutet nicht, dass die Kultur resistent ist.',
      )).toBeInTheDocument();
      expect(screen.getByText(/„Eigene Auswahl“ übernimmt die Namen, „Von der Kultur übernommen“ verwendet/)).toBeInTheDocument();
      expect(screen.getByText(/^Ältere Dateien mit „Schädlings- und Krankheitseinträge \(JSON\)“ werden weiter gelesen/)).toBeInTheDocument();
    });

    it.each([
      ['de', ['Grundregeln', 'Kultur und Sorte', 'Mengen und Erträge', 'Saisonale Zeiträume', 'Listen mit Notizen',
        'Erlaubte Werte', 'Saatgut und Keimung', 'Standort und Pflege', 'Anbau und Ertrag', 'Weitere Eigenschaften']],
      ['en', ['Basics', 'Crop and variety', 'Quantities and yields', 'Seasonal time windows', 'Lists with notes',
        'Allowed values', 'Seeds and germination', 'Site and care', 'Cultivation and yield', 'Other properties']],
    ])('structures the help into section headings in %s, export tip first', async (language, headings) => {
      const localized = i18n.getFixedT(language, 'crops') as unknown as typeof t;
      render(
        <ThemeProvider theme={theme}>
          <CropsImportStartDialog open onClose={vi.fn()} onFileSelected={vi.fn()} preparing={false} t={localized} />
        </ThemeProvider>,
      );
      await userEvent.click(screen.getByRole('button', { name: localized('import.help.toggle') }));
      expect(screen.getAllByRole('heading').map((heading) => heading.textContent))
        .toEqual(expect.arrayContaining(headings));
      const collapse = screen.getByText(localized('import.help.exportTip'));
      expect(collapse.compareDocumentPosition(screen.getByText(headings[0])) & Node.DOCUMENT_POSITION_FOLLOWING)
        .toBeTruthy();
    });

    it('lists every importable enum column exactly once, with the values the import accepts', async () => {
      renderDialog();
      await userEvent.click(screen.getByRole('button', { name: 'Welche Werte sind erlaubt?' }));
      const enumColumns = getLocalizedCropColumns(t).filter((column) => column.enumExport);
      for (const column of enumColumns) {
        const values = Object.values(column.enumExport ?? {}).join(', ');
        expect(screen.getAllByText(values).length, column.key).toBeGreaterThanOrEqual(1);
        expect(screen.getAllByText(column.header).length, column.key).toBeGreaterThanOrEqual(1);
      }
      expect(screen.getAllByRole('listitem').filter((item) => item.querySelector('.MuiListItemText-secondary')))
        .toHaveLength(enumColumns.length);
    });
  });
});
