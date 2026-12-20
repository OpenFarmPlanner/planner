import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FeedbackDialog } from '../components/feedback/FeedbackDialog';

const submitMock = vi.fn();

vi.mock('../api/api', () => ({
  feedbackAPI: {
    submit: (payload: unknown) => submitMock(payload),
  },
}));

const baseProps = {
  open: true,
  projectName: 'Gemüsebetrieb Kraienhemke',
  route: '/app/planting-plans',
  userEmail: 'bauer@example.com',
  onClose: vi.fn(),
};

describe('FeedbackDialog', () => {
  beforeEach(() => {
    submitMock.mockReset();
    submitMock.mockResolvedValue({ data: { id: 1, email_delivered: true } });
  });

  it('shows the automatically transmitted context with the real project and route', () => {
    render(<FeedbackDialog {...baseProps} />);

    expect(screen.getByText(/Projekt „Gemüsebetrieb Kraienhemke“/)).toBeInTheDocument();
    expect(screen.getByText(/Ansicht „\/app\/planting-plans“/)).toBeInTheDocument();
  });

  it('keeps the submit button enabled and shows a field error when submitted empty or with spaces', async () => {
    const user = userEvent.setup();
    render(<FeedbackDialog {...baseProps} />);

    const message = screen.getByRole('textbox');
    const submit = screen.getByRole('button', { name: 'Absenden' });
    expect(submit).toBeEnabled();
    expect(message).not.toHaveAttribute('aria-invalid', 'true');

    await user.click(submit);
    expect(submitMock).not.toHaveBeenCalled();
    expect(message).toHaveAttribute('aria-invalid', 'true');
    expect(message).toHaveAccessibleDescription('Gib eine Nachricht ein.');
    expect(message).toHaveFocus();

    await user.type(message, '   ');
    await user.click(submit);
    expect(submitMock).not.toHaveBeenCalled();
    expect(message).toHaveAttribute('aria-invalid', 'true');
    expect(message).toHaveFocus();

    await user.clear(message);
    await user.type(message, 'Hallo');
    expect(message).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText('Gib eine Nachricht ein.')).not.toBeInTheDocument();
  });

  it('prevents double submission while a feedback request is in flight', async () => {
    let resolveSubmit: (value: { data: { id: number; email_delivered: boolean } }) => void = () => {};
    submitMock.mockReturnValue(new Promise((resolve) => { resolveSubmit = resolve; }));
    const user = userEvent.setup();
    render(<FeedbackDialog {...baseProps} />);

    const message = screen.getByRole('textbox');
    await user.type(message, 'Nur einmal senden');
    const form = message.closest('form') as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    expect(submitMock).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Absenden' })).toBeDisabled());
    await act(async () => {
      resolveSubmit({ data: { id: 1, email_delivered: true } });
    });
    await waitFor(() => expect(screen.getByText('Danke für dein Feedback!')).toBeInTheDocument());
  });

  it('opens the public community link without submitting or clearing a private draft', async () => {
    const user = userEvent.setup();
    render(<FeedbackDialog {...baseProps} />);

    const message = screen.getByRole('textbox');
    const consent = screen.getByRole('checkbox');
    const category = screen.getByRole('button', { name: 'Fehler' });
    await user.click(category);
    await user.type(message, 'Mein privater Entwurf');
    await user.click(consent);

    const link = screen.getByRole('link', { name: 'GitHub Discussions öffnen' });
    const privateTitle = screen.getByRole('heading', { name: 'Privates Feedback' });
    expect(link.compareDocumentPosition(privateTitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link).toHaveAttribute('href', 'https://github.com/OpenFarmPlanner/planner/discussions');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    link.focus();
    await user.keyboard('{Enter}');

    expect(submitMock).not.toHaveBeenCalled();
    expect(message).toHaveValue('Mein privater Entwurf');
    expect(consent).toBeChecked();
    expect(category).toHaveAttribute('aria-pressed', 'true');
  });

  it('only reveals and sends the account email when contact is allowed', async () => {
    render(<FeedbackDialog {...baseProps} />);

    expect(screen.queryByText(/bauer@example.com/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByText('bauer@example.com (aus deinem Konto)')).toBeInTheDocument();

    await userEvent.type(screen.getByRole('textbox'), 'Bitte melden');
    await userEvent.click(screen.getByRole('button', { name: 'Absenden' }));

    await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(1));
    expect(submitMock.mock.calls[0][0]).toMatchObject({
      contact_consent: true,
      message: 'Bitte melden',
      project_name: 'Gemüsebetrieb Kraienhemke',
      route: '/app/planting-plans',
      category: '',
    });
  });

  it('sends the selected category and shows the success state', async () => {
    render(<FeedbackDialog {...baseProps} />);

    await userEvent.click(screen.getByRole('button', { name: 'Fehler' }));
    await userEvent.type(screen.getByRole('textbox'), 'Etwas klemmt');
    await userEvent.click(screen.getByRole('button', { name: 'Absenden' }));

    await waitFor(() => expect(screen.getByText('Danke für dein Feedback!')).toBeInTheDocument());
    expect(submitMock.mock.calls[0][0]).toMatchObject({ category: 'bug', contact_consent: false });
    expect(screen.getByRole('button', { name: 'Schließen' })).toBeInTheDocument();
  });

  it('clears the category when the selected chip is clicked again', async () => {
    render(<FeedbackDialog {...baseProps} />);

    const bugChip = screen.getByRole('button', { name: 'Fehler' });
    await userEvent.click(bugChip);
    expect(bugChip).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(bugChip);
    expect(bugChip).toHaveAttribute('aria-pressed', 'false');

    await userEvent.type(screen.getByRole('textbox'), 'Etwas klemmt');
    await userEvent.click(screen.getByRole('button', { name: 'Absenden' }));

    await waitFor(() => expect(submitMock).toHaveBeenCalledTimes(1));
    expect(submitMock.mock.calls[0][0]).toMatchObject({ category: '' });
  });

  it('keeps the entered message and allows retrying when sending fails', async () => {
    submitMock.mockRejectedValueOnce(new Error('network'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<FeedbackDialog {...baseProps} />);

    await userEvent.type(screen.getByRole('textbox'), 'Zweiter Versuch');
    await userEvent.click(screen.getByRole('button', { name: 'Absenden' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
      'Dein Feedback konnte nicht gesendet werden. Bitte versuche es noch einmal.',
    ));
    expect(screen.getByRole('textbox')).toHaveValue('Zweiter Versuch');

    await userEvent.click(screen.getByRole('button', { name: 'Absenden' }));
    await waitFor(() => expect(screen.getByText('Danke für dein Feedback!')).toBeInTheDocument());
  });
});
