import { Fade, MenuItem, Select } from '@mui/material';
import { ThemeProvider } from '@mui/material/styles';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import theme from '../theme';

describe('MuiMenu theme transition (#3027)', () => {
  it('uses opacity-only Fade instead of Grow so options never scale or shift while opening', async () => {
    expect(theme.components?.MuiMenu?.defaultProps?.slots?.transition).toBe(Fade);

    const user = userEvent.setup();
    render(
      <ThemeProvider theme={theme}>
        <Select defaultValue="all" inputProps={{ 'aria-label': 'Standort' }}>
          <MenuItem value="all">Alle Standorte</MenuItem>
          <MenuItem value="hofgarten">Hofgarten</MenuItem>
          <MenuItem value="acker">Acker am Bach</MenuItem>
        </Select>
      </ThemeProvider>,
    );

    await user.click(screen.getByRole('combobox', { name: 'Standort' }));
    const listbox = await screen.findByRole('listbox');
    const paper = listbox.closest('.MuiMenu-paper') as HTMLElement;
    expect(paper).not.toBeNull();
    expect(paper.style.transform).not.toContain('scale(');
  });
});
