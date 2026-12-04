import { useId, useMemo, useRef, useState } from 'react';
import AddIcon from '@mui/icons-material/Add';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { Alert, Box, Button, Link, Stack, Typography } from '@mui/material';
import { cropAPI } from '../api/api';
import type { Crop, CropSupplierData } from '../api/types';
import { AppTooltip } from '../components/AppTooltip';
import { ConfirmationDialog } from '../components/feedback/ConfirmationDialog';
import { useTranslation } from '../i18n';
import { mapSupplierDataRowToInput } from '../pages/cropsSaveUtils';
import { resolveLocaleFromLanguage } from '../utils/numberLocalization';
import { formatOfferPrice } from '../utils/currency';
import { CropSupplierOfferEditor } from './CropSupplierOfferEditor';
import { formatNumber, formatPackageSizes } from './cropDetailFormatters';
import { offerSupplierId } from './supplierDataRows';
import { CropDetailList, CropDetailListRow } from './CropDetailList';

interface CropSupplierDataSectionProps {
  crop: Crop;
  crops: Crop[];
  onSaved?: (crop: Crop) => void;
  requestedOffer?: string;
  onCloseOffer?: () => void;
}

interface EditingOffer {
  offer?: CropSupplierData;
}

export function CropSupplierDataSection({ crop, crops, onSaved, requestedOffer, onCloseOffer }: CropSupplierDataSectionProps) {
  const { t, i18n } = useTranslation(['crops', 'common']);
  const titleId = useId();

  const [deleting, setDeleting] = useState<CropSupplierData | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const lock = useRef(false);
  const locale = resolveLocaleFromLanguage(i18n.resolvedLanguage ?? i18n.language);
  const rows = useMemo(() => {
    const offers = crop.supplier_data ?? [];
    const selected = crop.selected_seed_demand_supplier;
    return [...offers].sort((a, b) =>
      Number(offerSupplierId(b) === selected) - Number(offerSupplierId(a) === selected));
  }, [crop.supplier_data, crop.selected_seed_demand_supplier]);
  const supplierName = (row: CropSupplierData) => row.supplier?.name || row.supplier_name || t('crops:form.supplier');
  const [editing, setEditing] = useState<EditingOffer | null>(() => {
    if (requestedOffer === 'new') return {};
    const row = rows.find(offer => offer.id !== undefined && String(offer.id) === requestedOffer);
    return row ? { offer: row } : null;
  });
  const closeEditor = () => {
    setEditing(null);
    if (requestedOffer !== undefined) onCloseOffer?.();
  };

  const remove = async () => {
    if (!deleting || crop.id === undefined || lock.current) return;
    lock.current = true;
    setBusy(true);
    setDeleteError(false);
    try {
      const latest = (await cropAPI.get(crop.id)).data;
      if (!(latest.supplier_data ?? []).some((row) => row.id === deleting.id)) {
        onSaved?.(latest);
        setDeleting(null);
        return;
      }
      const remaining = (latest.supplier_data ?? []).filter((row) => row.id !== deleting.id);
      const response = await cropAPI.updateSupplierData(crop.id, remaining.map(mapSupplierDataRowToInput));
      onSaved?.(response.data);
      setDeleting(null);
    } catch {
      setDeleteError(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  return <Box component="section" aria-labelledby={titleId}
    sx={{ mb: 3, p: { xs: 1.25, sm: 2 }, border: '1px solid', borderColor: 'surface.surfaceBorder', borderRadius: 2, minWidth: 0 }}>
    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center', justifyContent: 'space-between', mb: 1.5 }}>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
        <Typography id={titleId} variant="h6">{t('crops:supplierData.title')}</Typography>
        <AppTooltip title={t('crops:form.supplierDataSectionDescription')}>
          <Box component="span" tabIndex={0} sx={{ display: 'inline-flex', color: 'text.secondary' }}>
            <InfoOutlinedIcon fontSize="small" />
          </Box>
        </AppTooltip>
      </Stack>
      <Button variant="outlined" startIcon={<AddIcon />} disabled={crop.id === undefined}
        onClick={() => setEditing({})}>{t('crops:supplierData.assign')}</Button>
    </Stack>
    {rows.length === 0 && <Typography variant="body2" color="text.secondary">{t('crops:form.noSupplierDataRows')}</Typography>}
    {rows.length > 0 && <CropDetailList>
      {rows.map((row, index) => {
        const name = supplierName(row);
        const label = (key: string) => t(`crops:${key}`);
        const packages = row.packaging_sizes ?? [];
        const currency = row.package_currency;
        const noData = label('noData');
        const packageLabel = currency && packages.some((pkg) => pkg.price != null)
          ? packages.flatMap((pkg) => {
            const size = formatPackageSizes([pkg], label, locale);
            if (size === noData) return [];
            return pkg.price == null ? size : `${size} · ${formatOfferPrice(pkg.price, currency, locale)}`;
          }).join(', ')
          : formatPackageSizes(packages, label, locale);
        return <CropDetailListRow
          key={row.id ?? `${row.supplier?.id ?? row.supplier_id ?? 'supplier'}-${index}`}
          name={name}
          description={row.notes}
          metadata={<>
            {(row.supplier_product_name || row.supplier_product_url) && <Box sx={{ minWidth: 0 }}>
              {row.supplier_product_name && <Typography variant="body2">{row.supplier_product_name}</Typography>}
              {row.supplier_product_url && <Link variant="body2" href={row.supplier_product_url}
                target="_blank" rel="noopener noreferrer" underline="hover">{row.supplier_product_url}</Link>}
            </Box>}
            {packageLabel && packageLabel !== noData && <Typography variant="body2" color="text.secondary">
              {t('crops:form.seedPackagesLabel')}: <Box component="span">{packageLabel}</Box>
            </Typography>}
            {row.germination_rate != null && <Typography variant="body2" color="text.secondary">
              {t('crops:supplierData.germination', { rate: formatNumber(row.germination_rate, label, locale) })}
            </Typography>}
            {row.source_url && <Link variant="body2" href={row.source_url} target="_blank"
              rel="noopener noreferrer" underline="hover">{t('crops:supplierData.source')}</Link>}
            {row.price != null && <Typography variant="body2" color="text.secondary">
              {t('crops:supplierData.legacyPrice', { amount: formatNumber(row.price, label, locale) })}
            </Typography>}
          </>}
          disabled={crop.id === undefined || row.id === undefined}
          editLabel={t('crops:supplierData.editNamed', { supplier: name })}
          deleteLabel={t('crops:supplierData.deleteNamed', { supplier: name })}
          onEdit={() => setEditing({ offer: row })}
          onDelete={() => { setDeleteError(false); setDeleting(row); }}
        />;
      })}
    </CropDetailList>}
    {requestedOffer !== undefined && !editing && <Alert severity="info" onClose={onCloseOffer}>
      {t('crops:supplierData.changed')}
    </Alert>}
    {editing && crop.id !== undefined && <CropSupplierOfferEditor crop={crop} crops={crops} offer={editing.offer}
      onSaved={(saved) => onSaved?.(saved)} onClose={closeEditor} />}
    <ConfirmationDialog open={Boolean(deleting)} title={t('crops:supplierData.delete')}
      message={<>{t('crops:supplierData.deleteConfirm', { supplier: deleting ? supplierName(deleting) : '' })}
        {deleteError && <Alert severity="error">{t('crops:supplierData.deleteError')}</Alert>}</>}
      messageTypographyProps={{ component: 'div' }} cancelLabel={t('common:actions.cancel')}
      confirmLabel={t('common:actions.delete')} onCancel={() => { if (!busy) setDeleting(null); }}
      onConfirm={() => { void remove(); }} cancelButtonProps={{ disabled: busy }}
      confirmButtonProps={{ disabled: busy, color: 'error' }} />
  </Box>;
}
