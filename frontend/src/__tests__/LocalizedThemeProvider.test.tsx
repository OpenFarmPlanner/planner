import { act, render, screen } from '@testing-library/react';
import { Pagination } from '@mui/material';
import { describe, expect, it } from 'vitest';

import i18n from '../i18n/config';
import LocalizedThemeProvider from '../i18n/LocalizedThemeProvider';
import { getDataGridLocaleText } from '../components/data-grid/localeText';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';

describe('Italian built-in controls and formatting', () => {
  it('updates MUI core and DataGrid controls when the active language changes', async () => {
    await i18n.changeLanguage('it');
    render(<LocalizedThemeProvider><Pagination count={3} /></LocalizedThemeProvider>);
    expect(screen.getByRole('button', { name: 'Vai alla pagina successiva' })).toBeEnabled();
    expect(getDataGridLocaleText().columnMenuSortAsc).toBe('Ordinamento crescente');
    await act(async () => { await i18n.changeLanguage('en'); });
    expect(screen.getByRole('button', { name: 'Go to next page' })).toBeEnabled();
  });

  it('formats Italian dates and numbers using it-IT', () => {
    const locale = resolveLocaleFromLanguage('it-CH');
    expect(locale).toBe('it-IT');
    expect(new Intl.NumberFormat(locale).format(12345.5)).toBe('12.345,5');
    expect(new Intl.DateTimeFormat(locale, { month: 'long' }).format(new Date(2026, 2, 1))).toBe('marzo');
  });
});

describe('European Portuguese built-in controls and formatting', () => {
  it('uses the pt-PT MUI core and DataGrid translations', async () => {
    await i18n.changeLanguage('pt');
    render(<LocalizedThemeProvider><Pagination count={3} /></LocalizedThemeProvider>);
    expect(screen.getByRole('button', { name: 'Próxima página' })).toBeEnabled();
    expect(getDataGridLocaleText().columnMenuSortAsc).toBe('Classificar por ordem crescente');
    await act(async () => { await i18n.changeLanguage('en'); });
  });

  it('formats pt and pt-BR with the single canonical pt-PT variant', () => {
    for (const language of ['pt', 'pt-PT', 'pt-BR']) {
      const locale = resolveLocaleFromLanguage(language);
      expect(locale).toBe('pt-PT');
      const parts = new Intl.NumberFormat(locale).formatToParts(12345.5);
      expect(parts.find(part => part.type === 'group')?.value).toMatch(/\s/u);
      expect(parts.find(part => part.type === 'decimal')?.value).toBe(',');
      expect(new Intl.DateTimeFormat(locale, { month: 'long' }).format(new Date(2026, 2, 1))).toBe('março');
    }
  });
});

describe('Dutch built-in controls and formatting', () => {
  it('uses the nl-NL MUI core and DataGrid translations', async () => {
    await i18n.changeLanguage('nl');
    render(<LocalizedThemeProvider><Pagination count={3} /></LocalizedThemeProvider>);
    expect(screen.getByRole('button', { name: 'Ga naar volgende pagina' })).toBeEnabled();
    expect(getDataGridLocaleText().columnMenuSortAsc).toBe('Oplopend sorteren');
    await act(async () => { await i18n.changeLanguage('en'); });
  });

  it('formats nl and nl-BE with the canonical nl-NL variant', () => {
    for (const language of ['nl', 'nl-NL', 'nl-BE']) {
      const locale = resolveLocaleFromLanguage(language);
      expect(locale).toBe('nl-NL');
      expect(new Intl.NumberFormat(locale).format(12345.5)).toBe('12.345,5');
      expect(new Intl.DateTimeFormat(locale, { month: 'long' }).format(new Date(2026, 2, 1))).toBe('maart');
    }
  });
});

describe('Swedish built-in controls and formatting', () => {
  it('uses the sv-SE MUI core and DataGrid translations', async () => {
    await i18n.changeLanguage('sv');
    render(<LocalizedThemeProvider><Pagination count={3} /></LocalizedThemeProvider>);
    expect(screen.getByRole('button', { name: 'Gå till nästa sida' })).toBeEnabled();
    expect(getDataGridLocaleText().columnMenuSortAsc).toBe('Sortera stigande');
    await act(async () => { await i18n.changeLanguage('en'); });
  });

  it('formats sv and sv-FI with the canonical sv-SE variant', () => {
    for (const language of ['sv', 'sv-SE', 'sv-FI']) {
      const locale = resolveLocaleFromLanguage(language);
      expect(locale).toBe('sv-SE');
      expect(new Intl.NumberFormat(locale).format(12345.5)).toBe('12\u00a0345,5');
      expect(new Intl.DateTimeFormat(locale, { month: 'long' }).format(new Date(2026, 2, 1))).toBe('mars');
    }
  });
});
