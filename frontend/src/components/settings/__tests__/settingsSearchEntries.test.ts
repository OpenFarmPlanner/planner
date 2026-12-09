import { describe, expect, it, vi } from 'vitest';
import type { TFunction } from 'i18next';
import i18n, { loadLanguages } from '../../../i18n/config';
import {
  REGIONAL_CROP_NAME_LANGUAGES,
  SUPPORTED_LANGUAGES,
  supportsRegionalCropNames,
  type SupportedLanguage,
} from '../../../i18n/languages';
import { filterCommands } from '../../../commands/commandPaletteUtils';
import { createSettingsSearchCommands } from '../../../commands/globalSearchCommands';
import {
  availableSettingsSearchEntries,
  type SettingsSearchContext,
} from '../settingsSearchEntries';

const NON_REGIONAL_LANGUAGES: SupportedLanguage[] = SUPPORTED_LANGUAGES
  .map(({ code }) => code)
  .filter((code) => !REGIONAL_CROP_NAME_LANGUAGES.has(code));

const contextFor = (
  uiLanguage: string,
  overrides: Partial<SettingsSearchContext> = {},
): SettingsSearchContext => ({
  hasActiveProject: true,
  isProjectAdmin: true,
  isSuperuser: false,
  isGuestDemoSession: false,
  isDevelopment: false,
  uiLanguage,
  ...overrides,
});

describe('supportsRegionalCropNames', () => {
  it('returns true for German and its regional BCP-47 tags', () => {
    for (const tag of ['de', 'de-DE', 'de-AT', 'de-CH', 'DE_at']) {
      expect(supportsRegionalCropNames(tag)).toBe(true);
    }
  });

  it.each(NON_REGIONAL_LANGUAGES)(
    'returns false for %s (no regional crop-name variants)',
    (language) => {
      expect(supportsRegionalCropNames(language)).toBe(false);
    },
  );

  it('returns false for regional tags of non-German languages and empty/unsupported tags', () => {
    for (const tag of ['en-US', 'en-GB', 'fr-CH', 'es-ES', 'it-CH', 'pt-PT', 'pt-BR', 'nl-NL', 'nl-BE', 'ja', '', null, undefined]) {
      expect(supportsRegionalCropNames(tag)).toBe(false);
    }
  });
});

describe('availableSettingsSearchEntries — regional crop-name visibility', () => {
  it('includes the regional crop-name setting in German when an active project exists', () => {
    const ids = availableSettingsSearchEntries(contextFor('de')).map((entry) => entry.id);
    expect(ids).toContain('region');
  });

  it('includes the regional crop-name setting for German regional BCP-47 tags', () => {
    for (const tag of ['de-AT', 'de-CH', 'de-DE']) {
      const ids = availableSettingsSearchEntries(contextFor(tag)).map((entry) => entry.id);
      expect(ids).toContain('region');
    }
  });

  it('excludes the regional crop-name setting in German when no project is active', () => {
    const ids = availableSettingsSearchEntries(contextFor('de', { hasActiveProject: false })).map((entry) => entry.id);
    expect(ids).not.toContain('region');
  });

  it.each(NON_REGIONAL_LANGUAGES)(
    'omits the regional crop-name setting in %s while keeping other general project settings',
    (language) => {
      const ids = availableSettingsSearchEntries(contextFor(language)).map((entry) => entry.id);
      expect(ids).not.toContain('region');
      expect(ids).toEqual(expect.arrayContaining(['projectName', 'currency', 'bedDefaults']));
    },
  );
});

describe('createSettingsSearchCommands — regional crop-name availability', () => {
  it('finds the regional crop-name setting in German global search', async () => {
    await loadLanguages(['de']);
    const t = i18n.getFixedT('de') as TFunction;
    const commands = createSettingsSearchCommands({
      t,
      context: contextFor('de'),
      onNavigate: vi.fn(),
    });

    expect(filterCommands(commands, 'Regionale Begriffe').map((cmd) => cmd.id)).toContain('settings.project.region');
    expect(filterCommands(commands, 'Österreich').map((cmd) => cmd.id)).toContain('settings.project.region');
  });

  it.each(NON_REGIONAL_LANGUAGES)(
    'does not surface the regional crop-name setting in %s global search',
    async (language) => {
      await loadLanguages([language]);
      const t = i18n.getFixedT(language) as TFunction;
      const commands = createSettingsSearchCommands({
        t,
        context: contextFor(language),
        onNavigate: vi.fn(),
      });

      expect(commands.map((cmd) => cmd.id)).not.toContain('settings.project.region');
      expect(filterCommands(commands, 'region').map((cmd) => cmd.id)).not.toContain('settings.project.region');
      expect(filterCommands(commands, t('projectInvitations:projectRegion.label')).map((cmd) => cmd.id))
        .not.toContain('settings.project.region');
    },
  );
});
