import type { TFunction } from 'i18next';
import { OFFER_COLUMNS, SEED_EXEMPTION_OPTIONS, SEED_STATUS_OPTIONS } from '../crops/cropExchangeColumns';
import { formatPackageSizes } from '../crops/cropDetailFormatters';
import { formatOfferPrice } from '../utils/currency';
import { getActiveFormattingLocale } from '../utils/numberLocalization';
import type { PortableOffer, PortablePackage } from '../crops/supplierOffers';
import { formatHistoryChangeValue } from './cropsHistoryUtils';
import type { ImportDiffEntry } from './cropsPageUtils';
import { createMeasurements, type Measurements } from '../utils/measurements';

/** Files are metric, so the preview and its errors name their values in metric units. */
export const importMeasurements = (t: TFunction<'crops'>): Measurements => (
  createMeasurements('metric', getActiveFormattingLocale(), t as TFunction)
);

/** Preview lines for the supplier offers, packages and selection of a portable file (#2000). */
type ImportDiffChange = ImportDiffEntry;

const OFFER_FIELD_LABEL_KEYS: Record<string, string> = Object.fromEntries(
  OFFER_COLUMNS.map(column => [column.key, column.headerKey]),
);

const STATUS_OPTIONS: Record<string, Record<string, string>> = {
  seed_status: SEED_STATUS_OPTIONS, seed_exemption_status: SEED_EXEMPTION_OPTIONS,
};

const formatOfferValue = (field: string, value: unknown, t: TFunction<'crops'>): string => {
  const option = typeof value === 'string' ? STATUS_OPTIONS[field]?.[value] : undefined;
  return option ? t(option) : formatHistoryChangeValue(value, field, t, importMeasurements(t));
};

const packagePrice = (value: unknown): unknown => (
  typeof value === 'object' && value !== null ? (value as Partial<PortablePackage>).price : undefined
);

const formatPrice = (price: unknown, currency: unknown, t: TFunction<'crops'>): string => {
  if (price === null || price === undefined || price === '' || !Number.isFinite(Number(price))) {
    return t('history.emptyValue');
  }
  const locale = getActiveFormattingLocale();
  return typeof currency === 'string' && currency
    ? formatOfferPrice(String(price), currency, locale)
    : new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(Number(price));
};

const formatPackageSize = (value: unknown, t: TFunction<'crops'>): string => (
  formatPackageSizes(typeof value === 'object' && value !== null ? [value as PortablePackage] : [], t, importMeasurements(t))
);

export const isOfferDiffChange = (change: ImportDiffChange): boolean => (
  change.field === 'supplier_offer' || change.field === 'selected_seed_demand_supplier'
);

export const formatOfferDiffChange = (change: ImportDiffChange, t: TFunction<'crops'>): string => {
  if (change.field === 'selected_seed_demand_supplier') {
    const name = (value: unknown) => (typeof value === 'string' && value ? value : t('import.offers.noSelection'));
    return t('import.offers.selectionChanged', { current: name(change.current), new: name(change.new) });
  }
  const supplier = change.supplier ?? '';
  if (change.action === 'add') {
    const offer = change.new as Partial<PortableOffer> | null;
    return t('import.offers.added', { supplier, packages: offer?.packages?.length ?? 0 });
  }
  if (change.action === 'add_package') {
    return t('import.offers.packageAdded', {
      supplier, package: formatPackageSize(change.new, t), price: formatPrice(packagePrice(change.new), change.currency, t),
    });
  }
  if (change.action === 'update_package') {
    return t('import.offers.packageRepriced', {
      supplier, package: formatPackageSize(change.new, t),
      current: formatPrice(packagePrice(change.current), change.currency, t),
      new: formatPrice(packagePrice(change.new), change.currency, t),
    });
  }
  const field = change.offer_field ?? '';
  const fieldLabelKey = OFFER_FIELD_LABEL_KEYS[field];
  return t('import.offers.valueChanged', {
    supplier, field: fieldLabelKey ? t(fieldLabelKey) : field,
    current: formatOfferValue(field, change.current, t), new: formatOfferValue(field, change.new, t),
  });
};

const offersOf = (data: Record<string, unknown>): PortableOffer[] => (
  Array.isArray(data.supplier_offers) ? data.supplier_offers as PortableOffer[] : []
);

const isRecordedExemption = (status: unknown): boolean => (
  typeof status === 'string' && status !== 'unknown' && Object.hasOwn(SEED_EXEMPTION_OPTIONS, status)
);

const formatExemptionRecheck = (names: string[], t: TFunction<'crops'>): string => (
  t('import.offers.exemptionRecheck', {
    suppliers: new Intl.ListFormat(getActiveFormattingLocale()).format(names),
  })
);

export const changedOfferExemptionRecheck = (change: ImportDiffChange, t: TFunction<'crops'>): string | undefined => {
  if (change.field !== 'supplier_offer' || !change.supplier) return undefined;
  if (change.action === 'add' && isRecordedExemption((change.new as Partial<PortableOffer> | null)?.seed_exemption_status)) {
    return formatExemptionRecheck([change.supplier], t);
  }
  if (change.action === 'update' && change.offer_field === 'seed_exemption_status' && isRecordedExemption(change.new)) {
    return formatExemptionRecheck([change.supplier], t);
  }
  return undefined;
};

/** "Supplier data: 2 · Package sizes: 4" and the selection, for a crop the import creates. */
export const formatNewCropOffers = (data: Record<string, unknown>, t: TFunction<'crops'>): string[] => {
  const offers = offersOf(data);
  const lines = offers.length ? [t('import.offers.summary', {
    offers: offers.length, packages: offers.reduce((sum, offer) => sum + (offer.packages?.length ?? 0), 0),
  })] : [];
  if (typeof data.selected_supplier_name === 'string' && data.selected_supplier_name) {
    lines.push(t('import.offers.selection', { supplier: data.selected_supplier_name }));
  }
  const notedSuppliers = offers.filter(offer => isRecordedExemption(offer.seed_exemption_status)).map(offer => offer.supplier_name);
  if (notedSuppliers.length) lines.push(formatExemptionRecheck(notedSuppliers, t));
  return lines;
};
