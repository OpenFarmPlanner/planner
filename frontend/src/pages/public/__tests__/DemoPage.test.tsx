import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createTheme, ThemeProvider } from '@mui/material/styles';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthApiError } from '../../../auth/authApi';
import appTheme from '../../../theme';
import DemoPage from '../DemoPage';

const { startGuestDemoMock } = vi.hoisted(() => ({
  startGuestDemoMock: vi.fn(),
}));

vi.mock('../../../auth/useAuth', () => ({
  useAuth: () => ({ startGuestDemo: startGuestDemoMock }),
}));

function parseRgb(color: string): [number, number, number] {
  const match = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!match) {
    throw new Error(`Expected rgb()/rgba() color, got "${color}"`);
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = hex.replace('#', '');
  return [
    parseInt(normalized.slice(0, 2), 16),
    parseInt(normalized.slice(2, 4), 16),
    parseInt(normalized.slice(4, 6), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const channel = (value: number) => {
    const srgb = value / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(first: [number, number, number], second: [number, number, number]): number {
  const lighter = Math.max(relativeLuminance(first), relativeLuminance(second));
  const darker = Math.min(relativeLuminance(first), relativeLuminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

describe('DemoPage disabled countdown button contrast (#2956)', () => {
  beforeEach(() => {
    startGuestDemoMock.mockReset();
  });

  it.each([
    ['light', appTheme],
    ['dark', createTheme(appTheme, { palette: { mode: 'dark' } })],
  ] as const)('keeps the blocked countdown button readable in %s mode', async (_mode, theme) => {
    startGuestDemoMock.mockRejectedValue(
      new AuthApiError('Too many requests', { status: 429, retryAfterSeconds: 120 }),
    );

    render(
      <ThemeProvider theme={theme}>
        <MemoryRouter>
          <DemoPage />
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Demo jetzt starten' }));

    const button = await screen.findByRole('button', { name: /Demo wieder verfügbar in/i });
    await waitFor(() => expect(button).toBeDisabled());

    const styles = window.getComputedStyle(button);
    const expectedFg = hexToRgb(theme.palette.brandDark.text);
    const expectedBg = hexToRgb(theme.palette.brandDark.background);

    expect(parseRgb(styles.color)).toEqual(expectedFg);
    expect(parseRgb(styles.backgroundColor)).toEqual(expectedBg);
    expect(contrastRatio(parseRgb(styles.color), parseRgb(styles.backgroundColor))).toBeGreaterThanOrEqual(4.5);
  });

  it('uses the same readable dark-surface theme tokens while starting', async () => {
    startGuestDemoMock.mockReturnValue(new Promise<void>(() => {}));

    render(
      <ThemeProvider theme={appTheme}>
        <MemoryRouter>
          <DemoPage />
        </MemoryRouter>
      </ThemeProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Demo jetzt starten' }));

    const button = await screen.findByRole('button', { name: /Demo wird gestartet/i });
    expect(button).toBeDisabled();

    const styles = window.getComputedStyle(button);
    expect(parseRgb(styles.color)).toEqual(hexToRgb(appTheme.palette.brandDark.text));
    expect(parseRgb(styles.backgroundColor)).toEqual(hexToRgb(appTheme.palette.brandDark.background));
  });
});
