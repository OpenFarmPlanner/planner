import type { MouseEvent, ReactNode } from 'react';
import { Link as RouterLink } from 'react-router';
import { Box, CircularProgress, FormControl, Link, MenuItem, Stack, Typography } from '@mui/material';
import type { SxProps, Theme } from '@mui/material/styles';
import Inventory2OutlinedIcon from '@mui/icons-material/Inventory2Outlined';
import WarningAmberOutlinedIcon from '@mui/icons-material/WarningAmberOutlined';
import type { SeedDemand } from '../api/types';
import { useTranslation } from '../i18n';
import { FullCellTooltip } from '../components/data-grid';
import { cellHintUnderlineSx } from '../components/data-grid/styles';
import { TypeaheadSelect as Select } from '../components/inputs/TypeaheadSelect';
import {
  getDisplayedPackageCellState,
  getPackageBlockerTooltip,
  getPackageOfferId,
  getRequiredAmountDiagnostic,
  getSeedDemandInputLinks,
  type SeedDemandInputLabelContext,
  type SeedDemandOfferTarget,
} from './seedDemandDiagnostics';
import { formatPackageSelection, formatSeedDemandAmount } from './seedDemandFormat';
import { useMeasurements } from '../hooks/useMeasurements';

const SEED_DEMAND_NAMESPACES = ['crops', 'common', 'fields', 'plantingPlans'];

export type OpenSeedDemandOffer = (target: SeedDemandOfferTarget) => void;

/**
 * Offer links keep their Cultures deep link for a new tab or window; a plain
 * click opens the shared offer editor over Seed demand instead.
 */
function offerLinkProps(target: SeedDemandOfferTarget, onOpenOffer: OpenSeedDemandOffer | undefined) {
  if (!onOpenOffer) return {};
  return {
    'aria-haspopup': 'dialog' as const,
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onOpenOffer(target);
    },
  };
}

interface SeedDemandAmountProps {
  row: SeedDemand;
  sx?: SxProps<Theme>;
}

export function SeedDemandAmount({ row, sx }: SeedDemandAmountProps) {
  const measurements = useMeasurements();
  const { t } = useTranslation(SEED_DEMAND_NAMESPACES);
  return (
    <Typography variant="body2" sx={[{ whiteSpace: 'nowrap' }, ...(Array.isArray(sx) ? sx : [sx])]}>
      {formatSeedDemandAmount(row, t, measurements)}
    </Typography>
  );
}

interface SeedDemandBlockersProps {
  row: SeedDemand;
  labelContext: SeedDemandInputLabelContext;
  onOpenOffer?: OpenSeedDemandOffer;
}

/** Every reason the total is missing, each with the links that correct it. */
export function SeedDemandBlockers({ row, labelContext, onOpenOffer }: SeedDemandBlockersProps) {
  const { t } = useTranslation(SEED_DEMAND_NAMESPACES);
  const diagnostic = getRequiredAmountDiagnostic(row, t);
  if (!diagnostic) {
    return null;
  }
  return (
    <Stack spacing={1} sx={{ textAlign: 'start', overflowWrap: 'break-word' }} data-testid="seed-demand-blockers">
      {diagnostic.reasons.map(({ label, inputs }, index) => (
        <Stack key={index} spacing={0.25}>
          {/* Reasons are phrased to also fit inline ("bed area missing"); as a heading they start upper case. */}
          <Typography variant="body2" color="text.secondary" sx={{ '&::first-letter': { textTransform: 'uppercase' } }}>
            {label}
          </Typography>
          {getSeedDemandInputLinks(row, inputs, t, labelContext).map(link => (
            <Link key={link.path} component={RouterLink} to={link.path} variant="body2" underline="hover"
              {...(link.offer ? offerLinkProps(link.offer, onOpenOffer) : {})}>
              {link.label}
            </Link>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}

interface SeedDemandSupplierProps {
  row: SeedDemand;
  onChange: (cropId: number, supplierId: number | null) => void;
  onOpenOffer?: OpenSeedDemandOffer;
  /** The choice being saved; `undefined` while nothing is saving. */
  savingSupplierId?: number | null;
}

export function SeedDemandSupplier({ row, onChange, onOpenOffer, savingSupplierId }: SeedDemandSupplierProps) {
  const { t } = useTranslation(SEED_DEMAND_NAMESPACES);
  const supplierOptions = row.supplier_options ?? [];
  if (supplierOptions.length === 0) {
    return (
      <Link component={RouterLink} to={`/app/crops?cropId=${row.crop_id}&offer=new`} underline="hover" variant="body2"
        {...offerLinkProps({ cropId: row.crop_id, offerId: 'new' }, onOpenOffer)}>
        <span aria-hidden="true">+ </span>{t('seedDemand.assignSupplierAction')}
      </Link>
    );
  }
  if (supplierOptions.length === 1) {
    // Only one supplier is assigned, so there is nothing to choose: show it as
    // text rather than a disabled select.
    return (
      <Typography variant="body2" data-testid={`seed-demand-supplier-${row.crop_id}`} sx={{ overflowWrap: 'anywhere' }}>
        {supplierOptions[0].supplier_name}
      </Typography>
    );
  }

  const isSaving = savingSupplierId !== undefined;
  const shownSupplierId = isSaving ? savingSupplierId : row.selected_supplier_id;
  const selectedValue = shownSupplierId == null ? '' : String(shownSupplierId);
  const selectValue = supplierOptions.some(option => String(option.supplier_id) === selectedValue) ? selectedValue : '';
  return (
    <FormControl size="small" fullWidth sx={{ minWidth: 0 }}>
      <Select
        fullWidth
        /* Read-only rather than disabled, so the field keeps the focus. */
        readOnly={isSaving}
        inputProps={{ 'aria-label': t('seedDemand.columns.supplier') }}
        value={selectValue}
        /* Long supplier names wrap instead of ending in an ellipsis. */
        sx={{ '&& .MuiSelect-select': { py: 0.75, whiteSpace: 'normal', textOverflow: 'clip', overflowWrap: 'break-word' } }}
        onChange={(event) => {
          const value = String(event.target.value ?? '');
          onChange(row.crop_id, value ? Number(value) : null);
        }}
        displayEmpty
      >
        {/* Prompts for a choice first; once chosen, the same entry clears it. */}
        <MenuItem value="">
          {t(selectValue === '' ? 'seedDemand.selectSupplier' : 'seedDemand.clearSupplier')}
        </MenuItem>
        {supplierOptions.map((option) => (
          <MenuItem key={option.supplier_id} value={String(option.supplier_id)}>
            {option.supplier_name}
          </MenuItem>
        ))}
      </Select>
      {isSaving && (
        <CircularProgress
          size={16}
          aria-label={t('messages.saving')}
          sx={{ position: 'absolute', right: 4 * 8, top: 'calc(50% - 8px)' }}
        />
      )}
    </FormControl>
  );
}

interface SeedDemandPackagesProps {
  row: SeedDemand;
  /** In a card the explanation stays inline instead of covering a table cell. */
  compact?: boolean;
  onOpenOffer?: OpenSeedDemandOffer;
}

export function SeedDemandPackages({ row, compact = false, onOpenOffer }: SeedDemandPackagesProps) {
  const measurements = useMeasurements();
  const { t } = useTranslation(SEED_DEMAND_NAMESPACES);
  const offerId = getPackageOfferId(row);
  const tooltip = getPackageBlockerTooltip(row, t);
  // A dash may cover the whole cell; text keeps its own width so the column fits it.
  const inlineTriggerSx: SxProps<Theme> = { position: 'static', px: 0 };
  const dashTriggerSx: SxProps<Theme> = compact
    ? inlineTriggerSx
    : { px: { sm: 1, md: 2 }, py: 1, alignItems: 'flex-start' };

  switch (getDisplayedPackageCellState(row)) {
    case 'computed':
      return <Typography variant="body2">{formatPackageSelection(row, t, measurements)}</Typography>;
    case 'chooseSupplier':
    case 'unavailableRequirement':
      return (
        <FullCellTooltip title={tooltip} describeChild focusable triggerSx={dashTriggerSx}>
          <Typography variant="body2" color="text.secondary" data-testid="cell-hint" sx={cellHintUnderlineSx}>—</Typography>
        </FullCellTooltip>
      );
    case 'notConfigured':
      if (!offerId) return <Typography variant="body2">{t('seedDemand.noPackagesAvailable')}</Typography>;
      return (
        <FullCellTooltip title={tooltip} describeChild triggerSx={inlineTriggerSx}>
          <Link
            component={RouterLink}
            to={`/app/crops?cropId=${row.crop_id}&offer=${offerId}`}
            underline="hover"
            variant="body2"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
            {...offerLinkProps({ cropId: row.crop_id, offerId }, onOpenOffer)}
          >
            <Inventory2OutlinedIcon fontSize="inherit" />
            {t('seedDemand.addPackageSize')}
          </Link>
        </FullCellTooltip>
      );
    case 'calculationError':
    default:
      return (
        <FullCellTooltip title={tooltip} describeChild focusable triggerSx={inlineTriggerSx}>
          <Typography
            variant="body2"
            color="warning.main"
            sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
          >
            <WarningAmberOutlinedIcon fontSize="inherit" />
            {t('seedDemand.noPackageCalculationPossible')}
          </Typography>
        </FullCellTooltip>
      );
  }
}

/** A labelled line of a seed-demand card; the label column keeps values aligned. */
export function SeedDemandCardField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <Typography variant="caption" color="text.secondary" sx={{ pt: 0.25 }}>{label}</Typography>
      <Box sx={{ minWidth: 0 }}>{children}</Box>
    </>
  );
}
