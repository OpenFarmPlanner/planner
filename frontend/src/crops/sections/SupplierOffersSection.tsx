import { useEffect, useRef, useState, type ReactNode } from 'react';
import AddIcon from '@mui/icons-material/Add';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutlineOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  FormControl,
  FormHelperText,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import type { CropSupplierData, SeedStatus, Supplier, SupplierSeedPackage } from '../../api/types';
import { AppTooltip } from '../../components/AppTooltip';
import { CurrencyField } from '../../components/inputs/CurrencyField';
import { LocalizedDecimalField } from '../../components/inputs/LocalizedDecimalField';
import { TypeaheadSelect as Select } from '../../components/inputs/TypeaheadSelect';
import { useTranslation } from '../../i18n';
import { SeedExemptionStatusField } from '../SeedExemptionStatusField';
import {
  formatPackageAmountIssue,
  formatPackagePriceIssue,
  getAllSupplierEntryIssues,
  type SupplierEntryIssues,
  type SupplierOfferEntries,
} from '../supplierOfferEntries';
import {
  findSavedSupplierOffer,
  hasUnsavedEntryInput,
  isOnlySupplierChoice,
  toOfferDraftRow,
  type OpenedSupplierOffer,
  type SavedSupplierOffer,
} from '../supplierOfferSwitch';
import { offerSupplierId } from '../supplierDataRows';
import { CROP_DECIMAL_INPUT_FORMAT_OPTIONS } from '../validation';
import { useMeasurements } from '../../hooks/useMeasurements';
import { MeasurementField } from '../../components/inputs/MeasurementField';
import { withSwitchedUnit } from '../cropMeasurements';

// Entries switch from stacked fields to paired columns by their own width, so
// the full-screen phone dialog and the desktop dialog both get a fitting layout.
const WIDE_ENTRY = '@container (min-width: 34rem)';

const entryGridSx = {
  display: 'grid',
  gap: 1.5,
  alignItems: 'end',
  gridTemplateColumns: 'minmax(0, 1fr)',
  [WIDE_ENTRY]: { gridTemplateColumns: 'repeat(6, minmax(0, 1fr))' },
} as const;

const span = (columns: number) => ({
  width: '100%',
  minWidth: 0,
  [WIDE_ENTRY]: { gridColumn: `span ${columns}` },
});

// The germination error takes a grid row of its own, so it does not move the
// bottom-aligned controls beside the field. Taking back the grid gap above it
// leaves the helper text its usual distance to the field.
const germinationErrorSx = {
  mt: -1.5,
  [WIDE_ENTRY]: { gridColumn: '5 / span 2' },
} as const;

const subtleBoxSx = {
  border: '1px solid',
  borderColor: 'surface.surfaceSoftBorder',
  borderRadius: 1,
  bgcolor: 'surface.surfaceSubtleBackground',
  px: 1.5,
  py: 1,
} as const;

// Phones wrap a package into two lines (amount, unit and remove, then a
// full-width price); a rule keeps consecutive packages apart. Wider entries
// align them as single rows.
const packageRowSx = {
  display: 'grid',
  gap: 1,
  alignItems: 'start',
  gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr) 44px',
  gridTemplateAreas: '"amount unit remove" "price price price"',
  '& + &': { borderTop: '1px solid', borderColor: 'divider', pt: 1.5 },
  [WIDE_ENTRY]: {
    gridTemplateColumns: 'minmax(0, 9rem) minmax(0, 8rem) minmax(0, 14rem) 44px',
    gridTemplateAreas: '"amount unit price remove"',
    '& + &': { borderTop: 0, pt: 0 },
  },
} as const;

const SEED_STATUSES: SeedStatus[] = ['organic', 'in_conversion', 'conventional', 'unknown'];

type FocusTarget = { key: string; target: 'package' | 'addPackage' | 'supplier' } | 'newEntry' | 'addEntry';

const SUPPLIER_FIELD_SELECTOR = '[data-entry-focus="supplier"] [role="combobox"], [data-entry-focus="supplier"] button';

interface SupplierOffersSectionProps {
  rows: CropSupplierData[];
  /** Other saved offers of the same crop, used to catch duplicate suppliers before saving. */
  otherSupplierOffers?: readonly CropSupplierData[];
  /** The saved offers the rows currently edit. */
  openedOffers?: readonly OpenedSupplierOffer[];
  onRowsChange: (rows: CropSupplierData[]) => void;
  /** Rows after an entry was replaced by another offer or back by a new draft. */
  onOffersSwitch: (rows: CropSupplierData[], opened: OpenedSupplierOffer[]) => void;
  /** Runs `discard` after the user confirmed that unsaved input is lost. */
  onConfirmDiscard: (discard: () => void) => void;
  entries: SupplierOfferEntries;
  supplierOptions: Supplier[];
  suppliersLoading?: boolean;
  defaultOfferCurrency?: string;
  /** After a save attempt, rows with a missing supplier or currency show their error. */
  showIssues: boolean;
  onCreateSupplier: (index: number) => void;
  registerCreateSupplierButton: (index: number, element: HTMLButtonElement | null) => void;
}

const hasSupplierError = (issues: SupplierEntryIssues): boolean => (
  issues.missingSupplier || issues.duplicateSupplier
);

const NO_OFFERS: readonly CropSupplierData[] = [];
const NO_OPENED_OFFERS: readonly OpenedSupplierOffer[] = [];

const packageKind = (unit: SupplierSeedPackage['size_unit']) => (unit === 'g' ? 'smallWeight' as const : null);

function GroupHeading({ children }: { children: ReactNode }) {
  return <Typography variant="subtitle2" component="h4" sx={{ m: 0 }}>{children}</Typography>;
}

/**
 * The supplier entries of the dedicated offer editor: one collapsible entry per
 * supplier with its article, package sizes, seed and source information.
 */
export function SupplierOffersSection({
  rows,
  otherSupplierOffers = NO_OFFERS,
  openedOffers = NO_OPENED_OFFERS,
  onRowsChange,
  onOffersSwitch,
  onConfirmDiscard,
  entries,
  supplierOptions,
  suppliersLoading = false,
  defaultOfferCurrency,
  showIssues,
  onCreateSupplier,
  registerCreateSupplierButton,
}: SupplierOffersSectionProps) {
  const { t } = useTranslation(['crops', 'common']);
  const measurements = useMeasurements();
  const isMetric = measurements.system === 'metric';
  const rootRef = useRef<HTMLDivElement | null>(null);
  const pendingFocusRef = useRef<FocusTarget | null>(null);
  const handledRevealRef = useRef(entries.revealRequest.count);
  // Names the offer that just replaced an entry, for the status region.
  const [openedSupplierName, setOpenedSupplierName] = useState('');
  const hasSupplierOptions = supplierOptions.length > 0;
  const availableSupplierIds = new Set(supplierOptions.map((supplier) => supplier.id));
  const entryIssues = getAllSupplierEntryIssues(rows, otherSupplierOffers);

  const entryElement = (key: string) => (
    rootRef.current?.querySelector<HTMLElement>(`[data-supplier-entry="${key}"]`) ?? null
  );

  // Moves focus to the control that continues the user's last action, once it is rendered.
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    if (pending === 'addEntry') {
      rootRef.current?.querySelector<HTMLElement>('[data-supplier-action="add-entry"]')?.focus();
      return;
    }
    if (pending === 'newEntry') {
      const lastKey = entries.entries.at(-1)?.key;
      (lastKey ? entryElement(lastKey) : null)?.querySelector<HTMLElement>(SUPPLIER_FIELD_SELECTOR)?.focus();
      return;
    }
    const entry = entryElement(pending.key);
    if (pending.target === 'supplier') {
      entry?.querySelector<HTMLElement>(SUPPLIER_FIELD_SELECTOR)?.focus();
    } else if (pending.target === 'addPackage') {
      entry?.querySelector<HTMLElement>('[data-entry-action="add-package"]')?.focus();
    } else {
      Array.from(entry?.querySelectorAll<HTMLElement>('[data-package-amount] input') ?? []).at(-1)?.focus();
    }
  });

  useEffect(() => {
    const { count, key } = entries.revealRequest;
    if (count === handledRevealRef.current || !key) return;
    handledRevealRef.current = count;
    const entry = entryElement(key);
    const invalid = entry?.querySelector<HTMLElement>(
      '[data-entry-invalid] [role="combobox"], [data-entry-invalid] input:not([type="hidden"])',
    );
    if (invalid) invalid.focus();
    else entry?.scrollIntoView?.({ block: 'nearest' });
  }, [entries.revealRequest]);

  const updateRow = (index: number, patch: Partial<CropSupplierData>) => {
    onRowsChange(rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)));
  };
  const addRow = () => {
    onRowsChange([...rows, {
      supplier_name_input: '',
      packaging_sizes: [],
      ...(defaultOfferCurrency ? { package_currency: defaultOfferCurrency } : {}),
    }]);
    entries.add();
    pendingFocusRef.current = 'newEntry';
  };
  const removeRow = (index: number) => {
    onRowsChange(rows.filter((_row, rowIndex) => rowIndex !== index));
    entries.remove(index);
    pendingFocusRef.current = 'addEntry';
  };
  const updatePackages = (index: number, packages: SupplierSeedPackage[]) => updateRow(index, { packaging_sizes: packages });

  const supplierName = (row: CropSupplierData): string | null => {
    const selectedId = row.supplier_id ?? row.supplier?.id;
    return supplierOptions.find((supplier) => supplier.id === selectedId)?.name
      ?? row.supplier?.name ?? (row.supplier_name || null);
  };

  const releaseOffer = (offerId: number | undefined) => openedOffers.filter((item) => item.offer.id !== offerId);

  /** Replaces the entry at `index` by the saved offer, or moves to the entry that already shows it. */
  const showSavedOffer = (index: number, saved: SavedSupplierOffer, bySupplierChoice: boolean) => {
    const opened = releaseOffer(rows[index].id);
    const openIndex = saved.openIndex;
    const key = entries.entries[openIndex ?? index]?.key;
    if (openIndex === undefined) {
      const loaded = toOfferDraftRow(saved.offer, defaultOfferCurrency);
      onOffersSwitch(
        rows.map((row, rowIndex) => (rowIndex === index ? loaded : row)),
        [...opened, { offer: saved.offer, loaded, bySupplierChoice }],
      );
    } else {
      entries.setExpanded(openIndex, true);
      entries.remove(index);
      onOffersSwitch(rows.filter((_row, rowIndex) => rowIndex !== index), opened);
    }
    if (key) pendingFocusRef.current = { key, target: 'supplier' };
    setOpenedSupplierName(saved.offer.supplier?.name ?? saved.offer.supplier_name ?? '');
  };

  const chooseSupplier = (index: number, supplier: Supplier) => {
    const row = rows[index];
    const patch = {
      supplier_id: supplier.id,
      supplier,
      supplier_name_input: undefined,
      supplier_name: supplier.name,
    };
    setOpenedSupplierName('');
    if (supplier.id === undefined || !isOnlySupplierChoice(row, openedOffers, defaultOfferCurrency)) {
      updateRow(index, patch);
      return;
    }
    const saved = findSavedSupplierOffer(rows, index, supplier.id, otherSupplierOffers, openedOffers);
    if (saved) {
      showSavedOffer(index, saved, true);
    } else if (row.id !== undefined) {
      // A wrong pick: the opened offer keeps its supplier, the entry is new again.
      const draft = {
        ...patch,
        packaging_sizes: [],
        ...(defaultOfferCurrency ? { package_currency: defaultOfferCurrency } : {}),
      };
      onOffersSwitch(rows.map((item, rowIndex) => (rowIndex === index ? draft : item)), releaseOffer(row.id));
    } else {
      updateRow(index, patch);
    }
  };

  const savedOfferInConflict = (row: CropSupplierData, index: number): SavedSupplierOffer | null => {
    const supplierId = offerSupplierId(row);
    return supplierId === undefined
      ? null
      : findSavedSupplierOffer(rows, index, supplierId, otherSupplierOffers, openedOffers);
  };

  const editSavedOffer = (index: number, saved: SavedSupplierOffer) => {
    const show = () => showSavedOffer(index, saved, false);
    if (hasUnsavedEntryInput(rows[index], openedOffers, defaultOfferCurrency)) onConfirmDiscard(show);
    else show();
  };

  const isOpenedByChoice = (row: CropSupplierData) => (
    openedOffers.some((item) => item.bySupplierChoice && item.offer.id === row.id)
    && isOnlySupplierChoice(row, openedOffers, defaultOfferCurrency)
  );

  const renderSupplierField = (row: CropSupplierData, index: number, issues: SupplierEntryIssues) => {
    if (!hasSupplierOptions && suppliersLoading) {
      const labelId = `supplier-label-${entries.entries[index]?.key ?? index}`;
      return <FormControl data-entry-focus="supplier" sx={span(3)} disabled>
        <InputLabel id={labelId} shrink>{t('form.supplier')}</InputLabel>
        <Select
          fullWidth
          disabled
          labelId={labelId}
          value=""
          label={t('form.supplier')}
          displayEmpty
          renderValue={() => (
            <Typography component="span" color="text.secondary">{t('form.supplierPlaceholder')}</Typography>
          )}
        />
      </FormControl>;
    }
    if (!hasSupplierOptions) {
      return <Box data-entry-focus="supplier" sx={[subtleBoxSx, span(6), {
        display: 'flex', alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between',
        gap: 1, flexDirection: { xs: 'column', sm: 'row' }, py: 1.25,
      }]}>
        <Typography variant="body2" color="text.secondary">{t('form.noSuppliers')}</Typography>
        <Button ref={(element) => registerCreateSupplierButton(index, element)} variant="outlined" size="small"
          onClick={() => onCreateSupplier(index)}>
          {t('form.createSuppliers')}
        </Button>
      </Box>;
    }
    const selectedId = row.supplier_id ?? row.supplier?.id ?? null;
    const selectValue = typeof selectedId === 'number' && availableSupplierIds.has(selectedId) ? String(selectedId) : '';
    const labelId = `supplier-label-${entries.entries[index]?.key ?? index}`;
    const helpId = `${labelId}-help`;
    const showError = showIssues && hasSupplierError(issues);
    const savedInConflict = showError && issues.duplicateSupplier ? savedOfferInConflict(row, index) : null;
    const openedByChoice = !showError && isOpenedByChoice(row);
    const errorMessage = issues.missingSupplier
      ? t('form.supplierRequired')
      : t('errors.supplierDataDuplicate');
    return <FormControl data-entry-focus="supplier" data-entry-invalid={showError || undefined} error={showError}
      sx={span(3)}>
      <InputLabel id={labelId} shrink>{t('form.supplier')}</InputLabel>
      <Select
        fullWidth
        labelId={labelId}
        value={selectValue}
        label={t('form.supplier')}
        aria-describedby={showError || openedByChoice ? helpId : undefined}
        displayEmpty
        renderValue={(selected) => (selected
          ? supplierOptions.find((supplier) => String(supplier.id) === String(selected))?.name ?? ''
          : <Typography component="span" color="text.secondary">{t('form.supplierPlaceholder')}</Typography>)}
        onChange={(event) => {
          const parsedSupplierId = Number(String(event.target.value ?? ''));
          const selectedSupplier = supplierOptions.find((supplier) => supplier.id === parsedSupplierId);
          if (selectedSupplier) chooseSupplier(index, selectedSupplier);
        }}
      >
        {supplierOptions.map((supplier) => (
          <MenuItem key={supplier.id} value={String(supplier.id)}>{supplier.name}</MenuItem>
        ))}
      </Select>
      {showError && <FormHelperText id={helpId}>{errorMessage}</FormHelperText>}
      {openedByChoice && <FormHelperText id={helpId}>
        {t('form.supplierOfferOpened', { supplier: supplierName(row) })}
      </FormHelperText>}
      {savedInConflict && <Box>
        <Button size="small" onClick={() => editSavedOffer(index, savedInConflict)}>
          {t('form.supplierEditExisting')}
        </Button>
      </Box>}
    </FormControl>;
  };

  const renderPackages = (row: CropSupplierData, index: number, entryKey: string, issues: SupplierEntryIssues) => {
    const packages = row.packaging_sizes ?? [];
    const currency = row.package_currency ?? '';
    const currencyError = showIssues && issues.currencyRequired;
    return <Box component="section" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1.5 }}>
        <GroupHeading>{t('form.packageSizesGroup')}</GroupHeading>
        <Box data-entry-invalid={currencyError || undefined} sx={{ width: '100%', [WIDE_ENTRY]: { width: '17rem' } }}>
          <CurrencyField
            label={t('form.offerCurrency')}
            value={currency}
            onChange={(value) => updateRow(index, { package_currency: value })}
            error={currencyError}
            helperText={currencyError ? t('form.offerCurrencyRequired') : undefined}
          />
        </Box>
      </Box>
      {packages.length > 0 && <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {packages.map((pkg, packageIndex) => {
          const updatePackage = (patch: Partial<SupplierSeedPackage>) => updatePackages(
            index, packages.map((item, itemIndex) => (itemIndex === packageIndex ? { ...item, ...patch } : item)),
          );
          const packageIssues = issues.packages[packageIndex];
          const amountIssue = packageIssues?.amount === 'required' && !showIssues
            ? undefined
            : packageIssues?.amount;
          const amountError = formatPackageAmountIssue(amountIssue, t);
          const priceError = formatPackagePriceIssue(packageIssues?.price, t);
          const amountFieldProps = {
            'data-package-amount': true,
            'data-entry-invalid': Boolean(amountError) || undefined,
            label: t('form.seedAmountLabel'),
            value: pkg.size_value,
            onValueChange: (value: number | null) => updatePackage({ size_value: value }),
            error: Boolean(amountError),
            helperText: amountError,
            sx: { gridArea: 'amount', minWidth: 0 },
            inputMode: pkg.size_unit === 'seeds' ? 'numeric' as const : 'decimal' as const,
          };
          const changeUnit = (unit: SupplierSeedPackage['size_unit']) => updatePackage({
            size_unit: unit,
            size_value: typeof pkg.size_value === 'number'
              ? withSwitchedUnit(pkg.size_value, packageKind(pkg.size_unit), packageKind(unit), measurements)
              : pkg.size_value,
          });
          return <Box component="li" key={`${entryKey}-package-${packageIndex}`} sx={packageRowSx}>
            {isMetric || pkg.size_unit === 'seeds' ? (
              <LocalizedDecimalField {...amountFieldProps} formatOptions={CROP_DECIMAL_INPUT_FORMAT_OPTIONS} />
            ) : <MeasurementField kind="smallWeight" {...amountFieldProps} />}
            <Select
              value={pkg.size_unit}
              inputProps={{ 'aria-label': t('form.packageUnitLabel') }}
              onChange={(event) => changeUnit(event.target.value as SupplierSeedPackage['size_unit'])}
              sx={{ gridArea: 'unit', minWidth: 0 }}
            >
              <MenuItem value="g">{measurements.unit('smallWeight')}</MenuItem>
              <MenuItem value="seeds">{t('form.packageUnitSeeds')}</MenuItem>
            </Select>
            <LocalizedDecimalField
              data-entry-invalid={Boolean(priceError) || undefined}
              label={t('form.offerPackagePrice')}
              value={pkg.price}
              onValueChange={(value) => updatePackage({ price: value })}
              formatOptions={CROP_DECIMAL_INPUT_FORMAT_OPTIONS}
              error={Boolean(priceError)}
              helperText={priceError}
              sx={{ gridArea: 'price', minWidth: 0 }}
              slotProps={{ input: currency ? { endAdornment: <InputAdornment position="end">{currency}</InputAdornment> } : undefined }}
            />
            <IconButton
              color="error"
              onClick={() => {
                updatePackages(index, packages.filter((_item, itemIndex) => itemIndex !== packageIndex));
                pendingFocusRef.current = { key: entryKey, target: 'addPackage' };
              }}
              aria-label={t('form.removeSeedPackageAriaLabel')}
              sx={{ gridArea: 'remove', width: 44, height: 44 }}
            >
              <DeleteOutlineIcon fontSize="small" />
            </IconButton>
          </Box>;
        })}
      </Box>}
      <Box>
        <Button data-entry-action="add-package" size="small" startIcon={<AddIcon />} onClick={() => {
          updatePackages(index, [...packages, { size_value: null, size_unit: 'g' }]);
          pendingFocusRef.current = { key: entryKey, target: 'package' };
        }}>
          {t('form.addSeedPackage')}
        </Button>
      </Box>
    </Box>;
  };

  const renderEntryAction = (row: CropSupplierData, index: number, added: boolean, name: string) => {
    // Only saved data can be removed; a draft added in this dialog can be discarded.
    // The requested new draft has neither: Cancel leaves it.
    if (row.id === undefined && !added) return null;
    const label = row.id !== undefined
      ? t('form.removeSupplierDataNamed', { supplier: name })
      : t('form.discardSupplierEntryNamed', { supplier: name });
    return <AppTooltip title={row.id !== undefined ? t('form.removeSupplierData') : t('form.discardSupplierEntry')}>
      <IconButton aria-label={label} onClick={() => removeRow(index)} sx={{ width: 44, height: 44, mr: 0.5 }}>
        {row.id !== undefined ? <DeleteOutlineIcon fontSize="small" /> : <CloseIcon fontSize="small" />}
      </IconButton>
    </AppTooltip>;
  };

  return <Box ref={rootRef} data-testid="crop-supplier-data-section"
    sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, mt: 1 }}>
    <Box role="status" sx={visuallyHidden}>
      {openedSupplierName && t('form.supplierOfferOpened', { supplier: openedSupplierName })}
    </Box>
    {rows.length === 0 && <Typography variant="body2" color="text.secondary">{t('form.noSupplierDataRows')}</Typography>}
    {rows.map((row, index) => {
      const entry = entries.entries[index];
      const entryKey = entry?.key ?? `entry-${index}`;
      const issues = entryIssues[index];
      const selectedId = row.supplier_id ?? row.supplier?.id ?? null;
      const showFields = hasSupplierOptions && typeof selectedId === 'number' && availableSupplierIds.has(selectedId);
      const name = supplierName(row);
      const displayName = name ?? t('form.supplierEntryUnselected');
      const packageCount = row.packaging_sizes?.length ?? 0;
      const headerId = `${entryKey}-header`;
      const germinationErrorId = `${entryKey}-germination-error`;
      const regionId = `${entryKey}-content`;
      return <Accordion
        key={entryKey}
        data-testid="crop-supplier-data-row"
        data-supplier-entry={entryKey}
        expanded={entry?.expanded ?? true}
        onChange={(_event, expanded) => entries.setExpanded(index, expanded)}
        disableGutters
        elevation={0}
        slots={{ heading: 'div' }}
        sx={{ border: 1, borderColor: 'divider', borderRadius: 1, minWidth: 0, '&::before': { display: 'none' } }}
      >
        <SupplierEntryHeader id={headerId} aria-controls={regionId}
          action={renderEntryAction(row, index, entry?.added ?? false, displayName)}>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 1, minWidth: 0 }}>
            <Typography variant="subtitle2" component="span" color={name ? 'text.primary' : 'text.secondary'}
              sx={{ overflowWrap: 'anywhere' }}>
              {displayName}
            </Typography>
            {(name || packageCount > 0) && <Typography variant="body2" component="span" color="text.secondary">
              {t('form.packageCount', { count: packageCount })}
            </Typography>}
          </Box>
        </SupplierEntryHeader>
        <AccordionDetails sx={{ containerType: 'inline-size', display: 'flex', flexDirection: 'column', gap: 2.5, pt: 0.5, minWidth: 0 }}>
          {/* A text under the supplier makes its cell taller: top-aligned, its neighbor stays level. */}
          <Box sx={[entryGridSx, ((showIssues && hasSupplierError(issues)) || isOpenedByChoice(row))
            && { alignItems: 'start' }]}>
            {renderSupplierField(row, index, issues)}
            {hasSupplierOptions && !showFields && <Box data-testid="crop-supplier-data-hint" sx={[subtleBoxSx, span(3)]}>
              <Typography variant="body2" color="text.secondary">{t('form.supplierDataSelectSupplierHint')}</Typography>
            </Box>}
            {showFields && <>
              <TextField label={t('form.supplierProductNameLabel')} value={row.supplier_product_name ?? ''}
                onChange={(event) => updateRow(index, { supplier_product_name: event.target.value })} sx={span(3)} />
              <TextField label={t('form.supplierProductUrl')} value={row.supplier_product_url ?? ''}
                onChange={(event) => updateRow(index, { supplier_product_url: event.target.value })} sx={span(6)} />
            </>}
          </Box>
          {showFields && <>
            {renderPackages(row, index, entryKey, issues)}
            <Box component="section" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
              <GroupHeading>{t('form.supplierSeedGroup')}</GroupHeading>
              <Box sx={entryGridSx}>
                <TextField select label={t('form.seedStatus')} value={row.seed_status ?? 'unknown'}
                  onChange={(event) => updateRow(index, { seed_status: event.target.value as SeedStatus })} sx={span(2)}>
                  {SEED_STATUSES.map((value) => (
                    <MenuItem key={value} value={value}>{t(`form.seedStatusOptions.${value}`)}</MenuItem>
                  ))}
                </TextField>
                <SeedExemptionStatusField value={row.seed_exemption_status ?? 'unknown'}
                  onChange={(value) => updateRow(index, { seed_exemption_status: value })} sx={span(2)} />
                <LocalizedDecimalField
                  data-entry-invalid={issues.germinationRateInvalid || undefined}
                  label={t('form.germinationRate')}
                  value={row.germination_rate}
                  onValueChange={(value) => updateRow(index, { germination_rate: value })}
                  formatOptions={CROP_DECIMAL_INPUT_FORMAT_OPTIONS}
                  error={issues.germinationRateInvalid}
                  slotProps={{ htmlInput: {
                    'aria-describedby': issues.germinationRateInvalid ? germinationErrorId : undefined,
                  } }}
                  sx={span(2)}
                />
                {issues.germinationRateInvalid && (
                  <Box sx={germinationErrorSx}>
                    <FormHelperText id={germinationErrorId} error variant="outlined">
                      {t('form.germinationRateError')}
                    </FormHelperText>
                  </Box>
                )}
              </Box>
            </Box>
            <Box component="section" sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
              <GroupHeading>{t('form.supplierMoreGroup')}</GroupHeading>
              <Box sx={entryGridSx}>
                <TextField label={t('form.supplierSourceUrl')} value={row.source_url ?? ''}
                  onChange={(event) => updateRow(index, { source_url: event.target.value })} sx={span(6)} />
                <TextField label={t('form.notes')} value={row.notes ?? ''} multiline minRows={2}
                  onChange={(event) => updateRow(index, { notes: event.target.value })} sx={span(6)} />
              </Box>
            </Box>
          </>}
        </AccordionDetails>
      </Accordion>;
    })}
    <Box>
      <Button data-supplier-action="add-entry" variant="outlined" startIcon={<AddIcon />} onClick={addRow}>
        {rows.length > 0 ? t('form.addAnotherSupplier') : t('supplierData.assign')}
      </Button>
    </Box>
  </Box>;
}

interface SupplierEntryHeaderProps {
  id: string;
  'aria-controls': string;
  action: ReactNode;
  children: ReactNode;
}

/**
 * The accordion summary inside a heading, with the entry's own action beside
 * the heading rather than nested in the toggle button.
 */
function SupplierEntryHeader({ id, 'aria-controls': controls, action, children }: SupplierEntryHeaderProps) {
  return <Box sx={{ display: 'flex', alignItems: 'center', minWidth: 0 }}>
    <Box component="h3" sx={{ m: 0, flex: '1 1 auto', minWidth: 0, fontSize: 'inherit', fontWeight: 'inherit' }}>
      <AccordionSummary id={id} aria-controls={controls} expandIcon={<ExpandMoreIcon />}
        sx={{ minHeight: 48, px: 1.5, '& .MuiAccordionSummary-content': { my: 1, minWidth: 0 } }}>
        {children}
      </AccordionSummary>
    </Box>
    {action}
  </Box>;
}
