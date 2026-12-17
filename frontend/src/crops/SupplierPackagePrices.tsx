import { useId } from 'react';
import { Box, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import type { CropSupplierData } from '../api/types';
import { useTranslation } from '../i18n';
import { formatOfferPrice } from '../utils/currency';
import { formatNumber, formatPackageSizes } from './cropDetailFormatters';

// A size and its price always share one line; the price stays right-aligned.
const rowSx = {
  display: 'flex', flexWrap: 'nowrap', alignItems: 'baseline', justifyContent: 'space-between',
  columnGap: 1.5, minWidth: 0, py: 0.125,
} as const;
const sizeSx = { whiteSpace: 'nowrap', minWidth: 0 } as const;
const priceSx = {
  flexShrink: 0, ml: 'auto', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
} as const;
const UNIT_ORDER: Record<string, number> = { seeds: 0, g: 1 };

type OfferPackage = NonNullable<CropSupplierData['packaging_sizes']>[number];

/** Seeds before grams, each ascending by size; only for display, the stored order stays. */
export function sortPackagesForDisplay(packages: readonly OfferPackage[]): OfferPackage[] {
  const rank = (pkg: OfferPackage) => UNIT_ORDER[pkg.size_unit ?? ''] ?? Object.keys(UNIT_ORDER).length;
  return [...packages].sort((a, b) => rank(a) - rank(b) || (a.size_value ?? 0) - (b.size_value ?? 0));
}

interface SupplierPackagePricesProps {
  offer: CropSupplierData;
  locale: string;
}

export function SupplierPackagePrices({ offer, locale }: SupplierPackagePricesProps) {
  const { t } = useTranslation('crops');
  const headingId = useId();
  const label = (key: string) => t(key);
  const noData = label('noData');
  const currency = offer.package_currency;
  const packages = sortPackagesForDisplay(offer.packaging_sizes ?? []).flatMap((pkg) => {
    const size = formatPackageSizes([pkg], label, locale);
    return size === noData ? [] : [{ size, price: pkg.price }];
  });
  const formatPrice = (price: number | string) => currency
    ? formatOfferPrice(price, currency, locale)
    : formatNumber(Number(price), label, locale);

  if (packages.length === 0) return null;
  return <Box sx={{ minWidth: 0, overflowWrap: 'normal' }}>
    <Typography id={headingId} variant="caption" color="text.secondary" component="p">
      {t('supplierData.packagesAndPrices')}
    </Typography>
    <Box component="ul" role="list" aria-labelledby={headingId} sx={{ m: 0, p: 0, listStyle: 'none' }}>
      {packages.map(({ size, price }, index) => <Box component="li" key={`${size}-${index}`} sx={rowSx}>
        <Typography variant="body2" component="span" sx={sizeSx}>{size}</Typography>
        {price == null
          ? <Typography variant="body2" component="span" color="text.secondary" sx={priceSx}>
            <span aria-hidden="true">–</span>
            <Box component="span" sx={visuallyHidden}>{t('supplierData.priceMissing')}</Box>
          </Typography>
          : <Typography variant="body2" component="span" sx={priceSx}>{formatPrice(price)}</Typography>}
      </Box>)}
    </Box>
  </Box>;
}
