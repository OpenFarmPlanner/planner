import { useState, useEffect, useRef, useCallback } from 'react';
import type { KeyboardEvent } from 'react';
import {
  Drawer,
  Box,
  Typography,
  Button,
  Tabs,
  Tab,
  CircularProgress,
  Stack,
  ImageList,
  ImageListItem,
  IconButton,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  LinearProgress,
  Alert,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import DeleteIcon from '@mui/icons-material/Delete';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ImageCropStage } from './ImageCropStage';
import { FULL_IMAGE, type CropRect } from './imageCropGeometry';
import { LazyRichTextEditor } from './LazyRichTextEditor';
import { noteAttachmentAPI } from '../../api/api';
import type { NoteAttachment } from '../../api/types';
import { useTranslation } from '../../i18n';
import { ConfirmationDialog } from '../feedback/ConfirmationDialog';
import { invalidateNoteAttachmentsCache } from './noteAttachmentsCache';
import { markdownComponents } from './markdownComponents';
import { DisabledActionTooltip } from '../DisabledActionTooltip';
import { useGuestDemoGuard } from '../../auth/useGuestDemoGuard';
import { AlertSnackbar } from '../feedback/AlertSnackbar';
import { DeleteUndoSnackbar } from './DeleteUndoSnackbar';
import { usePhotoDeletion } from './usePhotoDeletion';

export interface NotesDrawerProps {
  open: boolean;
  title: string;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void | Promise<void>;
  onClose: () => void;
  hasUnsavedChanges?: boolean;
  loading?: boolean;
  noteId?: number;
  onAttachmentsChanged?: () => void;
  saveError?: string;
  focusAttachments?: boolean;
  focusRequestId?: number;
  readOnly?: boolean;
}

const MAX_SIDE = 2560;
type DecodedImage = HTMLImageElement | ImageBitmap;

async function fileToImage(file: File): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // Some image formats supported by <img> (including SVG) have no bitmap decoder.
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(img.src); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(img.src); reject(new Error('Failed to load image.')); };
    img.src = URL.createObjectURL(file);
  });
}

async function renderProcessedFile(file: File, image: DecodedImage, rect: CropRect): Promise<File> {
  const crop = { x: rect.x * image.width, y: rect.y * image.height, width: rect.width * image.width, height: rect.height * image.height };

  const rawWidth = Math.max(1, Math.round(crop.width));
  const rawHeight = Math.max(1, Math.round(crop.height));
  const scale = Math.min(1, MAX_SIDE / Math.max(rawWidth, rawHeight));
  const targetWidth = Math.max(1, Math.round(rawWidth * scale));
  const targetHeight = Math.max(1, Math.round(rawHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');

  ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, targetWidth, targetHeight);

  const webp = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/webp', 0.92));
  if (webp) {
    return new File([webp], `${file.name.replace(/\.[^.]+$/, '')}.webp`, { type: 'image/webp' });
  }

  const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  if (!jpeg) throw new Error('Failed to encode image');
  return new File([jpeg], `${file.name.replace(/\.[^.]+$/, '')}.jpg`, { type: 'image/jpeg' });
}

export function NotesDrawer({ open, title, value, onChange, onSave, onClose, hasUnsavedChanges = false, loading = false, noteId, onAttachmentsChanged, saveError, focusAttachments = false, focusRequestId = 0, readOnly = false }: NotesDrawerProps) {
  const { t } = useTranslation('common');
  const { blockInGuestDemo } = useGuestDemoGuard();
  const [activeTab, setActiveTab] = useState<'edit' | 'preview'>('edit');
  const [attachmentState, setAttachmentState] = useState<{ noteId: number; items: NoteAttachment[] }>({ noteId: -1, items: [] });
  const attachments = open && noteId && attachmentState.noteId === noteId ? attachmentState.items : [];
  const [uploading, setUploading] = useState<boolean>(false);
  const [uploadProgress, setUploadProgress] = useState<number>(0);
  const [selectedImage, setSelectedImage] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string>('');
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState<boolean>(false);

  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [source, setSource] = useState<DecodedImage | null>(null);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [cameraStream, setCameraStream] = useState<MediaStream | null>(null);
  const [cameraReady, setCameraReady] = useState<boolean>(false);
  const [cameraTimedOut, setCameraTimedOut] = useState<boolean>(false);

  const {
    deletedPhotos, deletionError, setDeletionError, deletePhoto, dismissDeletedPhoto, restorePhoto,
  } = usePhotoDeletion({
    noteId: open ? noteId : undefined,
    onChanged: onAttachmentsChanged,
    setPhotos: (targetNoteId, update) => setAttachmentState((current) => (
      current.noteId === targetNoteId ? { noteId: targetNoteId, items: update(current.items) } : current
    )),
  });

  const attachmentsSectionRef = useRef<HTMLDivElement>(null);
  const cameraFileInputRef = useRef<HTMLInputElement>(null);
  const cameraVideoRef = useRef<HTMLVideoElement>(null);

  const loadAttachments = async (): Promise<void> => {
    if (!noteId) return;
    const response = await noteAttachmentAPI.list(noteId);
    setAttachmentState({ noteId, items: response.data });
  };

  useEffect(() => {
    if (!open) return;
    setActiveTab('edit');
    setConfirmDiscardOpen(false);
    setDeletionError('');
    if (!noteId) return;
    let cancelled = false;
    void noteAttachmentAPI.list(noteId).then((response) => {
      if (!cancelled) setAttachmentState({ noteId, items: response.data });
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [open, noteId, setDeletionError]);

  useEffect(() => {
    if (!pendingFile) return;
    let cancelled = false;
    let decoded: DecodedImage | undefined;
    void fileToImage(pendingFile).then(image => {
      if (cancelled) {
        if ('close' in image) image.close();
        return;
      }
      decoded = image;
      setSource(image);
      setCropRect(FULL_IMAGE);
    }).catch(() => {
      if (!cancelled) setUploadError(t('notesDrawer.uploadFailed'));
    });
    return () => {
      cancelled = true;
      if (decoded && 'close' in decoded) decoded.close();
    };
  }, [pendingFile, t]);

  const clearPendingSelection = (): void => {
    setPendingFile(null);
    setCropRect(null);
    setSource(null);
  };

  useEffect(() => {
    if (!open || !focusAttachments) return;
    if (!attachmentsSectionRef.current) return;
    attachmentsSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [open, focusAttachments, focusRequestId, attachments.length]);
  const openCropDialog = (file: File): void => {
    setUploadError('');
    setPendingFile(file);
    setCropRect(null);
    setSource(null);
  };

  const cameraStreamRef = useRef<MediaStream | null>(null);

  const closeCamera = (): void => {
    cameraStreamRef.current?.getTracks().forEach((track) => track.stop());
    cameraStreamRef.current = null;
    setCameraStream(null);
    setCameraReady(false);
    setCameraTimedOut(false);
  };

  // Stop any active stream if the drawer unmounts while the camera is open.
  useEffect(() => () => cameraStreamRef.current?.getTracks().forEach((track) => track.stop()), []);

  // A ref callback rather than a `[cameraStream]` effect: the <video> lives
  // inside a MUI Dialog, which can mount its content one render after `open`
  // flips to true. An effect keyed on `cameraStream` can fire while the node
  // is still null and never re-run once it exists, leaving the preview
  // permanently black. This runs exactly when the node is actually attached.
  const attachCameraVideo = useCallback((node: HTMLVideoElement | null) => {
    cameraVideoRef.current = node;
    if (!node || !cameraStreamRef.current) return undefined;
    node.srcObject = cameraStreamRef.current;
    // Some browsers don't honor the `autoPlay` attribute when srcObject is
    // assigned imperatively; without this the preview stays black. play()
    // isn't guaranteed to return a promise in every environment (e.g. jsdom).
    void node.play()?.catch(() => {});
    // A stream can be granted by the browser without ever producing a real
    // frame (camera locked by another app, virtual/remote-desktop camera with
    // no signal, ...). Without this, Capture would silently do nothing and
    // the user would be stuck looking at a black box with no explanation.
    const timeoutId = window.setTimeout(() => {
      if (!node.videoWidth) setCameraTimedOut(true);
    }, 4000);
    return () => window.clearTimeout(timeoutId);
  }, []);

  const handleTakePhotoClick = async (): Promise<void> => {
    if (blockInGuestDemo('noteAttachments')) {
      return;
    }
    // Touch devices already get the native camera app via the file input's
    // `capture` attribute below — a better experience than a custom in-page
    // stream. Desktop browsers ignore that attribute and just show a file
    // picker (see the "Choose from gallery" button), so open the webcam
    // directly there instead, falling back to the file picker if unavailable.
    const isLikelyTouchDevice = typeof window.matchMedia !== 'function' || window.matchMedia('(pointer: coarse)').matches;
    if (isLikelyTouchDevice || !navigator.mediaDevices?.getUserMedia) {
      cameraFileInputRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      cameraStreamRef.current = stream;
      setCameraReady(false);
      setCameraTimedOut(false);
      setCameraStream(stream);
    } catch {
      cameraFileInputRef.current?.click();
    }
  };

  const handleCameraFallbackToFilePicker = (): void => {
    closeCamera();
    cameraFileInputRef.current?.click();
  };

  const handleCameraCapture = (): void => {
    const video = cameraVideoRef.current;
    if (!video || !video.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (blob) openCropDialog(new File([blob], 'camera-photo.jpg', { type: 'image/jpeg' }));
      closeCamera();
    }, 'image/jpeg', 0.92);
  };

  const handleUpload = async (): Promise<void> => {
    if (!noteId || !pendingFile || !source || !cropRect) return;
    setUploading(true);
    try {
      const processed = await renderProcessedFile(pendingFile, source, cropRect);
      await noteAttachmentAPI.upload(noteId, processed, '', setUploadProgress);
      invalidateNoteAttachmentsCache(noteId);
      onAttachmentsChanged?.();
      await loadAttachments();
      clearPendingSelection();
    } catch (error) {
      const response =
        typeof error === 'object' && error !== null && 'response' in error
          ? (error as { response?: { status?: number; data?: { detail?: string } } }).response
          : undefined;
      const backendDetail = response?.data?.detail;
      const message = response?.status === 503
        ? (backendDetail ?? t('notesDrawer.backendUnavailable'))
        : (backendDetail ?? t('notesDrawer.uploadFailed'));
      setUploadError(message);
      console.error('Error uploading note attachment:', error);
    } finally {
      setUploading(false);
      setUploadProgress(0);
    }
  };

  const closeNestedUi = (): boolean => {
    if (confirmDiscardOpen) {
      setConfirmDiscardOpen(false);
      return true;
    }
    if (selectedImage) {
      setSelectedImage(null);
      return true;
    }
    if (pendingFile) {
      clearPendingSelection();
      return true;
    }
    return false;
  };

  const requestClose = (): void => {
    if (closeNestedUi()) {
      return;
    }
    if (hasUnsavedChanges) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if ((event.ctrlKey || event.metaKey) && (event.key === 'Enter' || event.key === 's')) {
      event.preventDefault();
      void handleSaveClick();
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      requestClose();
    }
  };

  const handleSaveClick = async (): Promise<void> => {
    if (loading || readOnly) {
      return;
    }
    await onSave();
  };

  // Inside the open drawer the offers stay reachable by keyboard and sit above
  // its action buttons; after closing they remain like any other undo offer.
  const undoOffers = deletedPhotos.map((photo, index) => (
    <DeleteUndoSnackbar
      key={photo.attachmentId}
      open
      disablePortal={open}
      message={t('notesDrawer.photoDeleted')}
      undoLabel={t('actions.undo')}
      testId="note-photo-delete-snackbar"
      offsetIndex={open ? index + 1 : index}
      anchorOrigin={{ vertical: 'bottom', horizontal: open ? 'right' : 'center' }}
      onClose={() => dismissDeletedPhoto(photo.attachmentId)}
      onUndo={() => { void restorePhoto(photo); }}
    />
  ));

  return (
    <>
      <Drawer
        anchor="right"
        open={open}
        onClose={requestClose}
        slotProps={{
          paper: { sx: { width: { xs: '100%', sm: '680px' }, maxWidth: '95vw' } }
        }}
      >
        <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', p: 3 }} onKeyDown={handleKeyDown}>
          <Typography variant="h6" gutterBottom sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
          {saveError && <Alert severity="error" sx={{ mb: 1 }}>{saveError}</Alert>}
          {deletionError && (
            <Alert severity="error" sx={{ mb: 1 }} onClose={() => setDeletionError('')}>{deletionError}</Alert>
          )}
          {!readOnly && <Tabs value={activeTab} onChange={(_, newValue) => setActiveTab(newValue)} sx={{ borderBottom: 1, borderColor: 'divider', mb: 2 }}>
            <Tab label={t('notesDrawer.tabs.edit')} value="edit" />
            <Tab label={t('notesDrawer.tabs.preview')} value="preview" />
          </Tabs>}

          {noteId && (
            <Box sx={{ mb: 2 }} ref={attachmentsSectionRef} tabIndex={-1}>
              {!readOnly && <Stack
                spacing={1}
                sx={{
                  mb: 1.5,
                  width: '100%',
                  maxWidth: { xs: '100%', sm: 420 },
                }}
              >
                <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ width: '100%' }}>
                  <Button variant="outlined" sx={{ flex: 1, minHeight: 40 }} onClick={() => { void handleTakePhotoClick(); }}>
                    {t('notesDrawer.takePhoto')}
                    <input
                      ref={cameraFileInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) openCropDialog(file);
                        e.target.value = '';
                      }}
                    />
                  </Button>
                  <Button
                    variant="outlined"
                    component="label"
                    sx={{ flex: 1, minHeight: 40 }}
                    onClick={(event) => {
                      // A label opens its file picker natively; stop that before the user picks a photo.
                      if (blockInGuestDemo('noteAttachments')) {
                        event.preventDefault();
                      }
                    }}
                  >
                    {t('notesDrawer.selectFromGallery')}
                    <input
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) openCropDialog(file);
                        e.target.value = '';
                      }}
                    />
                  </Button>
                </Stack>
                {uploading ? <Typography variant="body2">{t('notesDrawer.uploading')}</Typography> : null}
              </Stack>}
              {uploading && <LinearProgress variant="determinate" value={uploadProgress} />}
              <ImageList cols={4} rowHeight={84}>
                {attachments.map((attachment) => (
                  <ImageListItem key={attachment.id} sx={{
                    // Fill the tile and crop evenly; a photo's own aspect ratio must not size the row.
                    '& .MuiImageListItem-img': { height: '100%', minHeight: 0 },
                  }}>
                    <img src={attachment.image_url ?? attachment.image} alt={attachment.caption || t('notesDrawer.attachmentAlt')} loading="lazy" style={{ cursor: 'pointer' }} onClick={() => setSelectedImage(attachment.image_url ?? attachment.image)} />
                    {!readOnly && <IconButton size="small" aria-label={t('actions.delete')} sx={{ position: 'absolute', right: 2, top: 2, bgcolor: (theme) => alpha(theme.palette.common.black, 0.4), color: 'common.white' }} onClick={() => { void deletePhoto(attachment); }}>
                      <DeleteIcon fontSize="small" />
                    </IconButton>}
                  </ImageListItem>
                ))}
              </ImageList>
            </Box>
          )}

          <Box sx={{ flexGrow: 1, mb: 2, overflow: 'auto' }}>
            {!readOnly && activeTab === 'edit' ? (
              <LazyRichTextEditor value={value} onChange={onChange} minHeight={260} />
            ) : (
              <Box sx={{ p: 2, border: 1, borderColor: 'divider', borderRadius: 1, minHeight: '300px' }}>
                {value ? <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{value}</ReactMarkdown> : <Typography color="text.secondary" sx={{ fontStyle: "italic", }} >{t('notes.empty')}</Typography>}
              </Box>
            )}
          </Box>

          <Box sx={{ display: 'flex', gap: 2, justifyContent: 'flex-end' }}>
            <DisabledActionTooltip title={loading ? t('disabledReasons.busy') : ''}>
              <Button onClick={requestClose} disabled={loading} variant="outlined">{t(readOnly ? 'actions.close' : 'actions.cancel')}</Button>
            </DisabledActionTooltip>
            {!readOnly && <DisabledActionTooltip title={loading ? t('disabledReasons.busy') : ''}>
              <Button onClick={() => void handleSaveClick()} variant="contained" color="primary" loading={loading} loadingPosition="start" loadingIndicator={<CircularProgress size={16} />}><span>{t('actions.save')}</span></Button>
            </DisabledActionTooltip>}
          </Box>
          {open && undoOffers}
        </Box>

        <Dialog open={Boolean(selectedImage)} onClose={() => setSelectedImage(null)} maxWidth="lg" fullWidth>
          <DialogTitle>{t('notesDrawer.imageDialogTitle')}</DialogTitle>
          <DialogContent sx={{ display: 'flex', justifyContent: 'center', backgroundColor: 'common.black' }}>{selectedImage && <img src={selectedImage} style={{ width: '100%', maxHeight: '80vh', objectFit: 'contain' }} alt={t('notesDrawer.attachmentPreviewAlt')} />}</DialogContent>
          <DialogActions><Button onClick={() => setSelectedImage(null)}>{t('actions.close')}</Button></DialogActions>
        </Dialog>

        <Dialog open={Boolean(pendingFile)} onClose={clearPendingSelection} maxWidth="md" fullWidth
          slotProps={{ container: { sx: { '@media (any-pointer: coarse)': { alignItems: 'flex-start' } } },
            paper: { sx: { '@media (max-width: 599px), (max-height: 500px)': {
            m: 1, width: 'calc(100% - 16px)', maxHeight: 'calc(100% - 16px)',
          } } } }}>
          <DialogTitle>{t('notesDrawer.cropDialogTitle')}</DialogTitle>
          <DialogContent>
            {uploadError && <Alert severity="error" sx={{ mb: 2 }}>{uploadError}</Alert>}
            {source && cropRect && <ImageCropStage source={source} rect={cropRect} onChange={setCropRect} />}
          </DialogContent>
          <DialogActions disableSpacing sx={{ flexWrap: 'wrap', gap: 1,
            '@media (max-width: 599px)': { '& .MuiButton-root': { minWidth: 0, minHeight: 44, px: 1 } },
          }}>
            <Button onClick={clearPendingSelection}>{t('actions.cancel')}</Button>
            <Button onClick={() => setCropRect(FULL_IMAGE)}>{t('actions.reset')}</Button>
            <DisabledActionTooltip title={uploading ? t('disabledReasons.busy') : !source ? t('disabledReasons.selectFile') : ''}>
              <Button onClick={() => void handleUpload()} disabled={uploading || !source} variant="contained">{t('actions.save')}</Button>
            </DisabledActionTooltip>
          </DialogActions>
        </Dialog>

        <Dialog open={Boolean(cameraStream)} onClose={closeCamera} maxWidth="md" fullWidth>
          <DialogTitle>{t('notesDrawer.camera.title')}</DialogTitle>
          <DialogContent sx={{ display: 'flex', flexDirection: 'column', p: 0 }}>
            {cameraTimedOut ? (
              <Alert severity="warning" sx={{ m: 2 }}>
                {t('notesDrawer.camera.noSignal')}
              </Alert>
            ) : null}
            <Box sx={{ position: 'relative', display: 'flex', justifyContent: 'center', backgroundColor: 'common.black' }}>
              <video
                ref={attachCameraVideo}
                autoPlay
                playsInline
                muted
                onLoadedMetadata={() => setCameraReady(true)}
                style={{ width: '100%', maxHeight: '70vh' }}
              />
              {!cameraReady && !cameraTimedOut ? (
                <Box sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <CircularProgress sx={{ color: 'white' }} />
                </Box>
              ) : null}
            </Box>
          </DialogContent>
          <DialogActions>
            <Button onClick={closeCamera}>{t('actions.cancel')}</Button>
            {cameraTimedOut ? (
              <Button onClick={handleCameraFallbackToFilePicker} variant="contained">{t('notesDrawer.camera.useFilePicker')}</Button>
            ) : (
              <DisabledActionTooltip title={!cameraReady ? t('disabledReasons.cameraNotReady') : ''}>
                <Button onClick={handleCameraCapture} variant="contained" disabled={!cameraReady}>{t('notesDrawer.camera.capture')}</Button>
              </DisabledActionTooltip>
            )}
          </DialogActions>
        </Dialog>

        <ConfirmationDialog
          open={confirmDiscardOpen}
          fullWidth
          title={t('notesDrawer.unsavedDialog.title')}
          message={t('notesDrawer.unsavedDialog.message')}
          cancelLabel={t('notesDrawer.unsavedDialog.continueEditing')}
          confirmLabel={t('notesDrawer.unsavedDialog.discardAndClose')}
          onCancel={() => setConfirmDiscardOpen(false)}
          onConfirm={() => {
            setConfirmDiscardOpen(false);
            onClose();
          }}
          cancelButtonProps={{ autoFocus: true, color: 'success', variant: 'contained' }}
          confirmButtonProps={{ color: 'error', variant: 'contained' }}
        />
      </Drawer>
      {!open && undoOffers}
      {!open && (
        <AlertSnackbar
          open={Boolean(deletionError)}
          severity="error"
          message={deletionError}
          onClose={() => setDeletionError('')}
        />
      )}
    </>
  );
}
