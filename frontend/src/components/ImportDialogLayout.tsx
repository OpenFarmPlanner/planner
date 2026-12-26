import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Alert, Box, Button, DialogActions, Typography } from '@mui/material';
import InsertDriveFileOutlinedIcon from '@mui/icons-material/InsertDriveFileOutlined';
import { DisabledActionTooltip } from './DisabledActionTooltip';
import { TruncatedTextWithTooltip } from './TruncatedTextWithTooltip';
import { useTranslation } from '../i18n';
import type { TabularFormat } from '../export/tabularFormats';

export interface ImportPreviewFileRowProps {
  fileName: string;
  actionLabel: string;
  actionAriaLabel: string;
  disabled?: boolean;
  onChooseAnotherFile: () => void;
}

export function ImportPreviewFileRow({
  fileName,
  actionLabel,
  actionAriaLabel,
  disabled = false,
  onChooseAnotherFile,
}: ImportPreviewFileRowProps) {
  return (
    <Box
      data-testid="import-preview-file-row"
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1,
        pl: 1.5,
        pr: 0.5,
        py: 0.5,
        minWidth: 0,
        border: '1px solid',
        borderColor: 'surface.surfaceBorder',
        borderRadius: 1,
        bgcolor: 'surface.surfaceSubtleBackground',
      }}
    >
      <InsertDriveFileOutlinedIcon
        fontSize="small"
        aria-hidden="true"
        sx={{ color: 'text.secondary', flexShrink: 0 }}
      />
      <TruncatedTextWithTooltip
        text={fileName}
        focusable
        openOnTap
        placement="bottom-start"
        data-testid="import-preview-file-name"
        slotProps={{
          tooltip: {
            sx: {
              maxWidth: 'min(320px, calc(100vw - 32px))',
              overflowWrap: 'anywhere',
            },
          },
        }}
        sx={{
          flex: '1 1 auto',
          minWidth: 0,
          typography: 'body2',
          fontWeight: 500,
          color: 'text.primary',
          borderRadius: 0.5,
          touchAction: 'manipulation',
        }}
      />
      <Button
        variant="text"
        size="small"
        disabled={disabled}
        aria-label={actionAriaLabel}
        onClick={onChooseAnotherFile}
        sx={{
          flexShrink: 0,
          whiteSpace: 'nowrap',
          px: 1.5,
          py: 0.75,
          minHeight: 36,
          minWidth: 'auto',
        }}
      >
        {actionLabel}
      </Button>
    </Box>
  );
}

export interface ImportDialogPrimaryAction {
  label: string;
  disabled?: boolean;
  disabledTooltip?: string;
  onClick: () => void;
}

export interface ImportDialogActionsProps {
  cancelLabel: string;
  cancelDisabled?: boolean;
  cancelDisabledTooltip?: string;
  cancelVariant?: 'text' | 'outlined';
  onCancel: () => void;
  primaryAction?: ImportDialogPrimaryAction | null;
}

const DEFAULT_GAP_PX = 8;

function getElementWidth(element: HTMLElement): number {
  const rectWidth = element.getBoundingClientRect().width;
  return rectWidth > 0 ? rectWidth : element.offsetWidth || element.clientWidth;
}

function getContainerInnerWidth(element: HTMLElement): number {
  const style = window.getComputedStyle(element);
  const padLeft = Number.parseFloat(style.paddingLeft) || 0;
  const padRight = Number.parseFloat(style.paddingRight) || 0;
  const outerWidth = element.clientWidth || element.getBoundingClientRect().width;
  return Math.max(0, outerWidth - padLeft - padRight);
}

function getGapPx(element: HTMLElement): number {
  const style = window.getComputedStyle(element);
  const gap = Number.parseFloat(style.columnGap) || Number.parseFloat(style.gap);
  return Number.isFinite(gap) && gap > 0 ? gap : DEFAULT_GAP_PX;
}

export function ImportDialogActions({
  cancelLabel,
  cancelDisabled = false,
  cancelDisabledTooltip,
  cancelVariant = 'text',
  onCancel,
  primaryAction = null,
}: ImportDialogActionsProps) {
  const [fontsEpoch, setFontsEpoch] = useState(0);
  const hasPrimary = primaryAction !== null;
  const measurementKey = hasPrimary
    ? `${cancelLabel}\u0000${cancelVariant}\u0000${primaryAction.label}\u0000${fontsEpoch}`
    : '';

  const [layoutState, setLayoutState] = useState<{ key: string; stacked: boolean }>({
    key: measurementKey,
    stacked: false,
  });

  const isStacked = hasPrimary && layoutState.key === measurementKey ? layoutState.stacked : false;
  const isStackedRef = useRef(isStacked);

  const actionsRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const requiredRowWidthRef = useRef(0);

  useLayoutEffect(() => {
    isStackedRef.current = isStacked;
  }, [isStacked]);

  useEffect(() => {
    if (!hasPrimary || typeof document === 'undefined' || !('fonts' in document)) {
      return undefined;
    }
    const fontSet = document.fonts;
    if (!fontSet || fontSet.status === 'loaded') {
      return undefined;
    }
    let active = true;
    void fontSet.ready.then(() => {
      if (active) setFontsEpoch(prev => prev + 1);
    });
    return () => {
      active = false;
    };
  }, [hasPrimary]);

  useLayoutEffect(() => {
    if (!hasPrimary) {
      requiredRowWidthRef.current = 0;
      return undefined;
    }

    const updateLayout = (canMeasureButtons: boolean) => {
      const container = actionsRef.current;
      if (!container) return;
      const available = getContainerInnerWidth(container);
      if (canMeasureButtons && cancelRef.current && primaryRef.current) {
        const cancelWidth = getElementWidth(cancelRef.current);
        const primaryWidth = getElementWidth(primaryRef.current);
        if (cancelWidth > 0 && primaryWidth > 0) {
          requiredRowWidthRef.current = cancelWidth + getGapPx(container) + primaryWidth;
        }
      }
      const required = requiredRowWidthRef.current;
      const nextStacked = available > 0 && required > available + 0.5;
      setLayoutState(previous => (
        previous.key === measurementKey && previous.stacked === nextStacked
          ? previous
          : { key: measurementKey, stacked: nextStacked }
      ));
    };

    updateLayout(!isStackedRef.current);

    if (typeof ResizeObserver === 'undefined' || !actionsRef.current) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      updateLayout(!isStackedRef.current);
    });
    observer.observe(actionsRef.current);
    return () => {
      observer.disconnect();
    };
  }, [hasPrimary, measurementKey]);

  const cancelButton = (
    <Button
      key={cancelDisabledTooltip !== undefined ? undefined : 'cancel'}
      ref={cancelRef}
      variant={cancelVariant}
      disabled={cancelDisabled}
      onClick={onCancel}
      sx={{
        whiteSpace: 'nowrap',
        flexShrink: 0,
        ...(cancelVariant === 'text' ? { px: 2 } : {}),
        ...(isStacked ? { width: '100%' } : {}),
      }}
    >
      {cancelLabel}
    </Button>
  );

  const cancelAction = cancelDisabledTooltip !== undefined ? (
    <DisabledActionTooltip key="cancel" title={cancelDisabledTooltip} fullWidth={isStacked}>
      {cancelButton}
    </DisabledActionTooltip>
  ) : cancelButton;

  const primaryButton = primaryAction ? (
    <Button
      key={primaryAction.disabledTooltip !== undefined ? undefined : 'primary'}
      ref={primaryRef}
      variant="contained"
      disabled={primaryAction.disabled}
      onClick={primaryAction.onClick}
      sx={{
        whiteSpace: 'nowrap',
        flexShrink: 0,
        ...(isStacked ? { width: '100%' } : {}),
      }}
    >
      {primaryAction.label}
    </Button>
  ) : null;

  const primaryActionNode = primaryAction && primaryButton ? (
    primaryAction.disabledTooltip !== undefined ? (
      <DisabledActionTooltip key="primary" title={primaryAction.disabledTooltip} fullWidth={isStacked}>
        {primaryButton}
      </DisabledActionTooltip>
    ) : primaryButton
  ) : null;

  return (
    <DialogActions
      ref={actionsRef}
      disableSpacing
      data-testid="import-dialog-actions"
      data-layout={isStacked ? 'stacked' : 'row'}
      sx={{
        display: 'flex',
        flexDirection: isStacked ? 'column' : 'row',
        justifyContent: isStacked ? 'stretch' : 'flex-end',
        alignItems: isStacked ? 'stretch' : 'center',
        gap: 1,
        px: { xs: 1, sm: 3 },
        py: { xs: 1, sm: 1.5 },
      }}
    >
      {isStacked ? (
        <>
          {primaryActionNode}
          {cancelAction}
        </>
      ) : (
        <>
          {cancelAction}
          {primaryActionNode}
        </>
      )}
    </DialogActions>
  );
}

/** The file formats a template can be offered in. */
export type ImportTemplateFormat = TabularFormat | 'json';

export interface ImportTemplateDownloadsProps<Format extends ImportTemplateFormat> {
  /** In display order; all get the same weight. */
  formats: readonly Format[];
  onDownload: (format: Format) => void;
  disabled?: boolean;
  /** The format whose template is being generated. */
  pendingFormat?: Format | null;
}

/** One label followed by equally weighted template downloads, shared by the file import dialogs. */
export function ImportTemplateDownloads<Format extends ImportTemplateFormat>({
  formats,
  onDownload,
  disabled = false,
  pendingFormat = null,
}: ImportTemplateDownloadsProps<Format>) {
  const { t } = useTranslation('crops');
  return (
    <Box>
      <Typography variant="body2" color="text.secondary">
        {t('import.templateDownloads.heading')}
      </Typography>
      {/* The negative margin offsets the button padding, so the first format lines up with the label. */}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 0.5, ml: -1.5 }}>
        {formats.map(format => {
          const name = t(`import.templateDownloads.formats.${format}`);
          return (
            <Button
              key={format}
              type="button"
              variant="text"
              aria-label={t('import.templateDownloads.buttonLabel', { format: name })}
              disabled={disabled}
              loading={pendingFormat === format}
              onClick={() => onDownload(format)}
              sx={{ px: 1.5, minWidth: 0 }}
            >
              {name}
            </Button>
          );
        })}
      </Box>
    </Box>
  );
}

/** A file that belongs elsewhere: what it holds and where to go instead. */
export function ForeignImportFileAlert({ title, hint }: { title: string; hint: string }) {
  return (
    <Alert severity="error">
      <Typography variant="subtitle2">{title}</Typography>
      <Typography variant="body2">{hint}</Typography>
    </Alert>
  );
}
