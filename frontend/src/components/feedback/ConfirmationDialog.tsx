import type { ReactNode, Ref } from 'react';
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
  type ButtonProps,
  type DialogProps,
  type SxProps,
  type Theme,
  type TypographyProps,
} from '@mui/material';

type DialogButtonProps = Omit<ButtonProps, 'children' | 'onClick'>;
type DialogMessageProps = Omit<TypographyProps, 'children'>;

interface ConfirmationDialogProps {
  open: boolean;
  title: ReactNode;
  message: ReactNode;
  cancelLabel: ReactNode;
  confirmLabel: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  hideConfirm?: boolean;
  titleRef?: Ref<HTMLHeadingElement>;
  maxWidth?: DialogProps['maxWidth'];
  fullWidth?: DialogProps['fullWidth'];
  container?: DialogProps['container'];
  titleSx?: SxProps<Theme>;
  contentSx?: SxProps<Theme>;
  messageTypographyProps?: DialogMessageProps;
  cancelButtonProps?: DialogButtonProps;
  confirmButtonProps?: DialogButtonProps;
  actionsSx?: SxProps<Theme>;
  /**
   * Ignores backdrop clicks (Escape still cancels via onCancel). Use this
   * when the interaction that opens the dialog is itself a touch/click
   * outside some other element: on real touch devices, that single physical
   * tap can deliver a synthesized mousedown *and* a later click/mouseup for
   * the same gesture, and by the time the second one lands the backdrop has
   * already mounted under the same coordinates - closing the dialog again
   * within the same tap that opened it.
   */
  disableBackdropClose?: boolean;
}

export function ConfirmationDialog({
  open,
  title,
  message,
  cancelLabel,
  confirmLabel,
  onCancel,
  onConfirm,
  hideConfirm = false,
  titleRef,
  maxWidth = 'xs',
  fullWidth,
  container,
  titleSx,
  contentSx,
  messageTypographyProps,
  cancelButtonProps,
  confirmButtonProps,
  actionsSx,
  disableBackdropClose,
}: ConfirmationDialogProps) {
  const handleClose = (_event: unknown, reason: 'backdropClick' | 'escapeKeyDown'): void => {
    if (disableBackdropClose && reason === 'backdropClick') return;
    onCancel();
  };

  return (
    <Dialog open={open} onClose={handleClose} maxWidth={maxWidth} fullWidth={fullWidth} container={container}>
      <DialogTitle
        ref={titleRef}
        tabIndex={titleRef ? -1 : undefined}
        sx={titleRef ? [{ '&:focus': { outline: 'none' } }, ...(Array.isArray(titleSx) ? titleSx : titleSx ? [titleSx] : [])] : titleSx}
      >
        {title}
      </DialogTitle>
      <DialogContent sx={contentSx}>
        <Typography variant="body2" {...messageTypographyProps}>
          {message}
        </Typography>
      </DialogContent>
      <DialogActions sx={actionsSx}>
        {/*
          This dialog is used exclusively for destructive/irreversible confirmations
          (delete, remove, discard). Cancel must always be the button that receives
          default focus, so a reflexive Enter press never triggers the destructive
          action — only an explicit click, or Tab+Enter/Space onto the confirm
          button, may do that. `autoFocus` on the confirm button is intentionally
          stripped even if a caller passes it in confirmButtonProps.
        */}
        <Button autoFocus {...cancelButtonProps} onClick={onCancel}>
          {cancelLabel}
        </Button>
        {!hideConfirm && (
          <Button {...confirmButtonProps} autoFocus={false} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
