import { useContext } from 'react';
import { AuthContext } from '../auth/authContextShared';
import { currencyForRegion } from '../utils/currency';

/** The active project's currency for new supplier offers. */
export function useDefaultOfferCurrency(): string | undefined {
  const auth = useContext(AuthContext);
  const membership = auth?.user?.memberships?.find((item) => item.project_id === auth.activeProjectId);
  return membership?.project_default_currency || currencyForRegion(membership?.project_region);
}
