import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { useSubmitFieldErrors } from '../hooks/useSubmitFieldErrors';

function Form({ onSend }: { onSend: () => void }) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const fields = useSubmitFieldErrors({
    first: first ? '' : 'First is missing',
    second: second ? '' : 'Second is missing',
  });
  return (
    <form noValidate onSubmit={(event) => { event.preventDefault(); if (fields.validate()) onSend(); }}>
      <input aria-label="First" ref={fields.inputRefFor('first')} value={first} onChange={(event) => setFirst(event.target.value)} />
      <input aria-label="Second" ref={fields.inputRefFor('second')} value={second} onChange={(event) => setSecond(event.target.value)} />
      <output>{[fields.messageFor('first'), fields.messageFor('second')].filter(Boolean).join(', ')}</output>
      <button type="submit">Send</button>
      <button type="button" onClick={fields.reset}>Reset</button>
    </form>
  );
}

describe('useSubmitFieldErrors', () => {
  const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const type = (name: string, value: string) => fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });

  it('reports nothing until submit, then every problem, focusing the first invalid field each time', () => {
    const onSend = vi.fn();
    render(<Form onSend={onSend} />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    press('Send');
    expect(screen.getByRole('status')).toHaveTextContent('First is missing, Second is missing');
    expect(screen.getByRole('textbox', { name: 'First' })).toHaveFocus();

    screen.getByRole('button', { name: 'Send' }).focus();
    press('Send');
    expect(screen.getByRole('textbox', { name: 'First' })).toHaveFocus();

    type('First', 'a');
    expect(screen.getByRole('status')).toHaveTextContent(/^Second is missing$/);
    press('Send');
    expect(screen.getByRole('textbox', { name: 'Second' })).toHaveFocus();
    expect(onSend).not.toHaveBeenCalled();

    type('Second', 'b');
    press('Send');
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('hides the errors again after a reset', () => {
    render(<Form onSend={vi.fn()} />);
    press('Send');
    press('Reset');
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('focuses the first requested field via focusFirst', () => {
    function ServerFocusForm() {
      const fields = useSubmitFieldErrors({ first: '', second: '' });
      return (
        <div>
          <input aria-label="First" ref={fields.inputRefFor('first')} />
          <input aria-label="Second" ref={fields.inputRefFor('second')} />
          <button type="button" onClick={() => fields.focusFirst(['second'])}>Focus second</button>
        </div>
      );
    }
    render(<ServerFocusForm />);
    fireEvent.click(screen.getByRole('button', { name: 'Focus second' }));
    expect(screen.getByRole('textbox', { name: 'Second' })).toHaveFocus();
  });
});
