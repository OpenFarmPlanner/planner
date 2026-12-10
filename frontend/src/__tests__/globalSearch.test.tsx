import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { TFunction } from 'i18next';
import i18n from '../i18n/config';
import { CommandPalette } from '../commands/CommandPalette';
import { filterCommands } from '../commands/commandPaletteUtils';
import {
  GLOBAL_SEARCH_MANUAL_LIMIT,
  createDocumentationCommands,
  createManualSearchCommands,
  createSettingsSearchCommands,
} from '../commands/globalSearchCommands';
import type { CommandSpec } from '../commands/types';
import { API_DOCS_URL, API_IMPORT_GUIDE_URL, CROP_LIBRARY_TOKEN_DOCS_URL } from '../api/apiDocsUrl';
import {
  FOCUS_SETTINGS_SECTION_STATE,
  availableSettingsSearchEntries,
  type SettingsSearchContext,
} from '../components/settings/settingsSearchEntries';
import type { ManualSearchHit } from '../manual/manualSearch';

const t = i18n.getFixedT('de') as TFunction;

const memberContext: SettingsSearchContext = {
  hasActiveProject: true,
  isProjectAdmin: false,
  isSuperuser: false,
  isGuestDemoSession: false,
  isDevelopment: false,
  uiLanguage: 'de',
};

const ids = (context: SettingsSearchContext) => availableSettingsSearchEntries(context).map((entry) => entry.id);

const command = (overrides: Partial<CommandSpec>): CommandSpec => ({
  id: 'fixture',
  label: 'Fixture',
  keywords: [],
  group: 'project',
  contextTags: ['global'],
  action: vi.fn(),
  ...overrides,
});

describe('filterCommands', () => {
  it('requires every normalized term somewhere in the label, subtitle or aliases', () => {
    const password = command({ id: 'password', label: 'Passwort ändern', subtitle: 'Kontoeinstellungen › Anmeldung & Sicherheit' });
    const email = command({ id: 'email', label: 'E-Mail-Adresse ändern', keywords: ['mail'] });

    expect(filterCommands([password, email], 'andern')).toEqual([password, email]);
    expect(filterCommands([password, email], 'PASSWORT konto')).toEqual([password]);
    expect(filterCommands([password, email], 'passwort mail')).toEqual([]);
  });

  it('lists search-only results for a query only', () => {
    const action = command({ id: 'action', label: 'Projekteinstellungen öffnen' });
    const setting = command({ id: 'setting', label: 'Saison-Muster', group: 'settings', searchOnly: true });

    expect(filterCommands([action, setting], '  ')).toEqual([action]);
    expect(filterCommands([action, setting], 'saison')).toEqual([setting]);
  });
});

describe('availableSettingsSearchEntries', () => {
  it('offers project settings only with an active project', () => {
    expect(ids(memberContext)).toContain('seasonPattern');
    expect(ids({ ...memberContext, hasActiveProject: false })).not.toContain('seasonPattern');
    expect(ids({ ...memberContext, hasActiveProject: false })).toContain('apiTokens');
  });

  it('keeps admin-only, platform-admin and development settings hidden from others', () => {
    expect(ids(memberContext)).not.toContain('deleteProject');
    expect(ids(memberContext)).not.toContain('cropLibraryToken');
    expect(ids(memberContext)).not.toContain('developer');

    const admin = ids({ ...memberContext, isProjectAdmin: true, isSuperuser: true, isDevelopment: true });
    expect(admin).toEqual(expect.arrayContaining(['deleteProject', 'cropLibraryToken', 'developer']));
  });

  it('does not offer account changes in the guest demo', () => {
    const guest = ids({ ...memberContext, isProjectAdmin: true, isGuestDemoSession: true });

    expect(guest).toEqual(expect.arrayContaining(['language', 'whatsNew', 'seasonPattern']));
    for (const id of ['password', 'email', 'apiTokens', 'dataExport', 'deleteAccount', 'deleteProject']) {
      expect(guest).not.toContain(id);
    }
  });
});

describe('createSettingsSearchCommands', () => {
  it('finds the API tokens under "API" and leads to their section with a focus request', () => {
    const onNavigate = vi.fn();
    const commands = createSettingsSearchCommands({ t, context: memberContext, onNavigate });

    const [apiTokens] = filterCommands(commands, 'API');
    expect(apiTokens).toMatchObject({
      label: 'API-Tokens für externe Tools',
      subtitle: 'Kontoeinstellungen › API-Zugriff',
      group: 'settings',
      searchOnly: true,
    });

    void apiTokens.action();
    expect(onNavigate).toHaveBeenCalledWith('/app/account-settings#api-access', { [FOCUS_SETTINGS_SECTION_STATE]: true });
  });

  it('matches localized and English aliases and names the page only once', () => {
    const commands = createSettingsSearchCommands({ t, context: memberContext, onNavigate: vi.fn() });

    expect(filterCommands(commands, 'season').map((entry) => entry.id)).toContain('settings.project.seasonPattern');
    expect(filterCommands(commands, 'kennwort').map((entry) => entry.id)).toEqual(['settings.account.password']);
    expect(commands.find((entry) => entry.id === 'settings.account.language')?.subtitle).toBe('Kontoeinstellungen');
  });
});

describe('createDocumentationCommands', () => {
  it('returns the API reference and the import guide for "API" and opens them in a new tab', () => {
    const openExternal = vi.fn();
    const results = filterCommands(createDocumentationCommands({ t, isSuperuser: false, openExternal }), 'api');

    expect(results.map((entry) => entry.id)).toEqual(['documentation.apiReference', 'documentation.apiImport']);
    expect(results.every((entry) => entry.opensInNewTab && entry.group === 'documentation')).toBe(true);

    results.forEach((entry) => { void entry.action(); });
    expect(openExternal.mock.calls).toEqual([[API_DOCS_URL], [API_IMPORT_GUIDE_URL]]);
  });

  it('links the crop-library token documentation for platform admins only', () => {
    const openExternal = vi.fn();
    const commands = createDocumentationCommands({ t, isSuperuser: true, openExternal });
    const tokenDocs = commands.find((entry) => entry.id === 'documentation.cropLibraryTokenDocs');

    void tokenDocs?.action();
    expect(openExternal).toHaveBeenCalledWith(CROP_LIBRARY_TOKEN_DOCS_URL);
    expect(createDocumentationCommands({ t, isSuperuser: false }).map((entry) => entry.id))
      .not.toContain('documentation.cropLibraryTokenDocs');
  });
});

describe('createManualSearchCommands', () => {
  const hit = (heading: string | null, anchor: string | null): ManualSearchHit => ({
    entry: { chapter: 'import-and-export', chapterTitle: 'Import und Export', heading, anchor, text: 'Programmierschnittstelle API' },
    excerpt: '',
  });

  it('links each manual section in the UI language and keeps the chapter as context', () => {
    const openExternal = vi.fn();
    const [section, intro] = createManualSearchCommands({
      hits: [hit('Programmierschnittstelle', 'programmierschnittstelle'), hit(null, null)],
      language: 'de',
      manualLabel: 'Handbuch',
      baseUrl: '/',
      openExternal,
    });

    expect(section).toMatchObject({ label: 'Programmierschnittstelle', subtitle: 'Handbuch › Import und Export' });
    expect(intro).toMatchObject({ label: 'Import und Export', subtitle: 'Handbuch' });
    void section.action();
    expect(openExternal).toHaveBeenCalledWith('/handbuch/import-und-export#programmierschnittstelle');
  });

  it('does not repeat the manual name for a section of the start page', () => {
    const [section] = createManualSearchCommands({
      hits: [{ entry: { chapter: 'overview', chapterTitle: 'Handbuch', heading: 'Hilfe in der App', anchor: 'hilfe-in-der-app', text: '' }, excerpt: '' }],
      language: 'de',
      manualLabel: 'Handbuch',
    });
    expect(section.subtitle).toBe('Handbuch');
  });

  it('lists only the first manual hits', () => {
    const hits = Array.from({ length: 8 }, (_, index) => hit(`Abschnitt ${index}`, `abschnitt-${index}`));
    expect(createManualSearchCommands({ hits, language: 'de', manualLabel: 'Handbuch' }))
      .toHaveLength(GLOBAL_SEARCH_MANUAL_LIMIT);
  });
});

describe('CommandPalette as global search', () => {
  it('groups settings and documentation after the actions, with subtitles', () => {
    const settings = createSettingsSearchCommands({ t, context: memberContext, onNavigate: vi.fn() });
    const documentation = createDocumentationCommands({ t, isSuperuser: false, openExternal: vi.fn() });
    const commands = [
      ...settings,
      ...documentation,
      command({ id: 'account.settings', label: 'Kontoeinstellungen öffnen', group: 'account', keywords: ['api'] }),
    ];

    render(<CommandPalette open commands={commands} onClose={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Globale Suche' });
    expect(screen.queryByText('API-Tokens für externe Tools')).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'api' } });

    const headings = screen.getAllByRole('listitem').map((item) => item.querySelector('.MuiListSubheader-root')?.textContent)
      .filter(Boolean);
    expect(headings).toEqual(['Konto', 'Einstellungen', 'Dokumentation']);
    const tokenResult = screen.getByRole('button', { name: /API-Tokens für externe Tools/ });
    expect(within(tokenResult).getByText('Kontoeinstellungen › API-Zugriff')).toBeInTheDocument();
    const docsResult = screen.getByRole('button', { name: /API-Dokumentation öffnen/ });
    expect(docsResult).toHaveTextContent('öffnet in einem neuen Tab');
  });

  it('reports no results only once the manual index has been searched too', async () => {
    render(<CommandPalette open commands={[]} onClose={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: 'Globale Suche' });

    fireEvent.change(input, { target: { value: 'zzqxv' } });
    expect(screen.getByRole('status')).toHaveTextContent('Lädt...');
    expect(screen.queryByText('Keine passenden Ergebnisse gefunden.')).not.toBeInTheDocument();
    expect(await screen.findByText('Keine passenden Ergebnisse gefunden.')).toBeInTheDocument();

    fireEvent.change(input, { target: { value: 'Projekt' } });
    await waitFor(() => expect(screen.getByText('Dokumentation')).toBeInTheDocument());
    expect(screen.queryByText('Keine passenden Ergebnisse gefunden.')).not.toBeInTheDocument();
  });
});
