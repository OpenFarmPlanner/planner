import { csrfHeader, ensureCsrfCookie, request } from './authApi';
import type { AccountHintEvent, AccountHintsState } from './types';

export const readAccountHints = (account: number) =>
  request<AccountHintsState>(`/auth/account/hints/?account=${account}`, { cache: 'no-store' });

export async function postHintUpdate<T>(
  path: string,
  data: object,
  headers?: Record<string, string>,
): Promise<T> {
  if (!csrfHeader()['X-CSRFToken']) await ensureCsrfCookie();
  return request<T>(path, {
    method: 'POST',
    headers: { ...csrfHeader(), ...headers },
    body: JSON.stringify(data),
  });
}

export const writeAccountHint = (account: number, generation: number, event: AccountHintEvent | { event: 'reset' }) =>
  postHintUpdate<AccountHintsState>('/auth/account/hints/', { account, generation, ...event });
