import { useId } from 'react';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { Box, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import type { CropSupplierData } from '../api/types';
import { AppTooltip } from '../components/AppTooltip';
import { useTranslation } from '../i18n';
import { formatOfferPrice } from '../utils/currency';
import { formatNumber, formatPackageSizes } from './cropDetailFormatters';
import { wideCropDetailList } from './cropDetailListStyles';

// Full metadata row while the list is narrow; beside the other values (as before) once the list
// switches to its wide layout.
const blockSx = {
  gridColumn: '1 / -1', minWidth: 0, maxWidth: '24em', overflowWrap: 'normal',
  [wideCropDetailList]: { gridColumn: 'auto' },
} as const;
// Wraps instead of overlapping when a size and its price no longer fit on one line;
// the price then stays right-aligned on its own line.
const rowSx = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between',
  columnGap: 1.5, minWidth: 0, py: 0.125,
} as const;
const priceSx = {
  flexShrink: 0, ml: 'auto', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
} as const;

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
  const packages = (offer.packaging_sizes ?? []).flatMap((pkg) => {
    const size = formatPackageSizes([pkg], label, locale);
    return size === noData ? [] : [{ size, price: pkg.price }];
  });
  const formatPrice = (price: number | string) => currency
    ? formatOfferPrice(price, currency, locale)
    : formatNumber(Number(price), label, locale);

  return <>
    {packages.length > 0 && <Box sx={blockSx}>
      <Typography id={headingId} variant="caption" color="text.secondary" component="p">
        {t('supplierData.packagesAndPrices')}
      </Typography>
      <Box component="ul" role="list" aria-labelledby={headingId} sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {packages.map(({ size, price }, index) => <Box component="li" key={`${size}-${index}`} sx={rowSx}>
          <Typography variant="body2" component="span" sx={{ whiteSpace: 'nowrap' }}>{size}</Typography>
          {price == null
            ? <Typography variant="body2" component="span" color="text.secondary" sx={priceSx}>
              <span aria-hidden="true">–</span>
              <Box component="span" sx={visuallyHidden}>{t('supplierData.priceMissing')}</Box>
            </Typography>
            : <Typography variant="body2" component="span" sx={priceSx}>{formatPrice(price)}</Typography>}
        </Box>)}
      </Box>
    </Box>}
    {offer.price != null && <Box sx={{ ...blockSx, ...rowSx }}>
      <Typography variant="body2" component="span" color="text.secondary" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
        {t('supplierData.legacyPrice')}
        <AppTooltip title={t('supplierData.legacyPriceInfo')}>
          <Box component="span" tabIndex={0} sx={{ display: 'inline-flex', color: 'text.secondary' }}>
            <InfoOutlinedIcon fontSize="inherit" />
          </Box>
        </AppTooltip>
      </Typography>
      <Typography variant="body2" component="span" color="text.secondary" sx={priceSx}>
        {formatNumber(offer.price, label, locale)}
      </Typography>
    </Box>}
  </>;
}
