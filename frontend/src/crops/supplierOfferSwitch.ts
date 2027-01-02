/**
 * Choosing a supplier that already has an offer for the crop leads to that offer
 * (#3340), without ever dropping input unasked. These are the rules; the
 * supplier editor applies them.
 */
import type { CropSupplierData } from '../api/types';
import { hasSupplierRowChanges } from './cropFormChangeDetection';
import { hasSupplierInformation, offerSupplierId } from './supplierDataRows';

/** A saved offer the dialog currently edits. */
export interface OpenedSupplierOffer {
  /** The saved offer as read, for the conflict check on save. */
  offer: CropSupplierData;
  /** The entry as loaded into the dialog. */
  loaded: CropSupplierData;
  /** Opened by choosing its supplier in an empty entry: until changed, it still counts as that new entry. */
  bySupplierChoice: boolean;
}

export const toOfferDraftRow = (
  offer: CropSupplierData,
  defaultCurrency: string | undefined,
): CropSupplierData => {
  const packageCurrency = offer.package_currency || defaultCurrency;
  return { ...offer, ...(packageCurrency ? { package_currency: packageCurrency } : {}) };
};

const openedEntry = (
  row: CropSupplierData,
  opened: readonly OpenedSupplierOffer[],
): OpenedSupplierOffer | undefined => (
  row.id === undefined ? undefined : opened.find((item) => item.offer.id === row.id)
);

/** Whether the entry holds nothing but the chosen supplier, so replacing it loses nothing. */
export function isOnlySupplierChoice(
  row: CropSupplierData,
  opened: readonly OpenedSupplierOffer[],
  defaultCurrency: string | undefined,
): boolean {
  if (row.id === undefined) {
    return !hasSupplierInformation(row) && (!row.package_currency || row.package_currency === defaultCurrency);
  }
  const entry = openedEntry(row, opened);
  return Boolean(entry?.bySupplierChoice) && !hasSupplierRowChanges([entry!.loaded], [row]);
}

/** Whether replacing the entry by another offer would lose something the user entered. */
export function hasUnsavedEntryInput(
  row: CropSupplierData,
  opened: readonly OpenedSupplierOffer[],
  defaultCurrency: string | undefined,
): boolean {
  if (row.id === undefined) return !isOnlySupplierChoice(row, opened, defaultCurrency);
  const entry = openedEntry(row, opened);
  return !entry || hasSupplierRowChanges([entry.loaded], [row]);
}

export interface SavedSupplierOffer {
  offer: CropSupplierData;
  /** The entry of the dialog that already shows this offer, if any. */
  openIndex?: number;
}

/**
 * The saved offer of a supplier as seen from the entry at `index`: one that is
 * not open in the dialog, or one shown by another entry that still holds it.
 */
export function findSavedSupplierOffer(
  rows: readonly CropSupplierData[],
  index: number,
  supplierId: number,
  otherOffers: readonly CropSupplierData[],
  opened: readonly OpenedSupplierOffer[],
): SavedSupplierOffer | null {
  const other = otherOffers.find((offer) => offerSupplierId(offer) === supplierId);
  if (other) return { offer: other };
  for (const item of opened) {
    if (item.offer.id === rows[index]?.id || offerSupplierId(item.offer) !== supplierId) continue;
    const openIndex = rows.findIndex((row) => row.id === item.offer.id);
    if (openIndex >= 0 && offerSupplierId(rows[openIndex]) === supplierId) {
      return { offer: item.offer, openIndex };
    }
  }
  return null;
}
