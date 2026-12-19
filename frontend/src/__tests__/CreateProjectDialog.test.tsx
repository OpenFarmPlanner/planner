import { useState, type FormEvent } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CreateProjectDialog } from '../navigation/CreateProjectDialog';

function StatefulCreateProjectDialog({
  initialName = '',
  isCreating = false,
  onClose = vi.fn(),
  onSubmit = vi.fn((event: FormEvent<HTMLFormElement>) => event.preventDefault()),
}: {
  initialName?: string;
  isCreating?: boolean;
  onClose?: () => void;
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
}) {
  const [name, setName] = useState(initialName);
  return (
    <CreateProjectDialog
      open
      name={name}
      onNameChange={setName}
      isCreating={isCreating}
      onClose={onClose}
      onSubmit={onSubmit}
    />
  );
}

describe('CreateProjectDialog', () => {
  it('focuses the project name field on open and selects a prefilled name', () => {
    render(
      <CreateProjectDialog
        open
        name="Alpha"
        onNameChange={vi.fn()}
        isCreating={false}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );

    const input = screen.getByRole('textbox', { name: 'Projektname' }) as HTMLInputElement;

    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe('Alpha'.length);
  });

  it('keeps Enter submit and Escape close behavior available', () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn((event: FormEvent<HTMLFormElement>) => event.preventDefault());

    render(
      <CreateProjectDialog
        open
        name="Alpha"
        onNameChange={vi.fn()}
        isCreating={false}
        onClose={onClose}
        onSubmit={onSubmit}
      />,
    );

    const input = screen.getByRole('textbox', { name: 'Projektname' });
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' });
    fireEvent.submit(input.closest('form')!);
    expect(onSubmit).toHaveBeenCalled();

    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps submit enabled on empty or whitespace name, shows field error and focuses input, then clears on fix', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: FormEvent<HTMLFormElement>) => event.preventDefault());
    render(<StatefulCreateProjectDialog onSubmit={onSubmit} />);

    const input = screen.getByRole('textbox', { name: 'Projektname' });
    const submit = screen.getByRole('button', { name: 'Projekt anlegen' });

    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryByText('Gib einen Projektnamen ein.')).not.toBeInTheDocument();
    expect(submit).toBeEnabled();
    expect(input.closest('form')).toHaveAttribute('novalidate');

    await user.type(input, '   ');
    await user.click(submit);

    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText('Gib einen Projektnamen ein.')).toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveFocus();
    expect(input).toHaveValue('   ');

    await user.clear(input);
    await user.type(input, 'Hof Nord');
    expect(screen.queryByText('Gib einen Projektnamen ein.')).not.toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'false');

    await user.click(submit);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('disables actions while creating', () => {
    render(<StatefulCreateProjectDialog initialName="Hof Nord" isCreating />);

    expect(screen.getByRole('button', { name: 'Projekt anlegen' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Abbrechen' })).toBeDisabled();
  });
});
