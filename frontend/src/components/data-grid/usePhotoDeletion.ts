/** Deleting a note photo with an undo offer (#3450). */

import { useEffect, useRef, useState } from 'react';

import { noteAttachmentAPI } from '../../api/api';
import { extractApiErrorCode } from '../../api/errors';
import type { NoteAttachment } from '../../api/types';
import { useTranslation } from '../../i18n';
import { invalidateNoteAttachmentsCache } from './noteAttachmentsCache';

export interface DeletedPhoto {
  attachmentId: number;
  noteId: number;
  /** Refreshes the counts of the plan the photo belongs to. */
  onChanged?: () => void;
}

interface UsePhotoDeletionParams {
  /** The note the drawer currently shows. */
  noteId?: number;
  onChanged?: () => void;
  setPhotos: (noteId: number, update: (items: NoteAttachment[]) => NoteAttachment[]) => void;
}

export function usePhotoDeletion({ noteId, onChanged, setPhotos }: UsePhotoDeletionParams) {
  const { t } = useTranslation('common');
  const [deletedPhotos, setDeletedPhotos] = useState<DeletedPhoto[]>([]);
  const [deletionError, setDeletionError] = useState('');
  const pendingIds = useRef(new Set<number>());
  const shownNoteId = useRef(noteId);
  useEffect(() => { shownNoteId.current = noteId; }, [noteId]);

  /** Shows what the server holds now and refreshes previews and counts. */
  const refresh = async (photo: DeletedPhoto): Promise<void> => {
    invalidateNoteAttachmentsCache(photo.noteId);
    photo.onChanged?.();
    if (shownNoteId.current !== photo.noteId) return;
    try {
      const { data } = await noteAttachmentAPI.list(photo.noteId);
      setPhotos(photo.noteId, () => data);
    } catch (error) {
      console.error('Error loading note attachments:', error);
    }
  };

  const deletePhoto = async (attachment: NoteAttachment): Promise<void> => {
    if (!noteId || pendingIds.current.has(attachment.id)) return;
    pendingIds.current.add(attachment.id);
    const photo: DeletedPhoto = { attachmentId: attachment.id, noteId, onChanged };
    let previous: NoteAttachment[] = [];
    setPhotos(noteId, (items) => {
      previous = items;
      return items.filter((item) => item.id !== attachment.id);
    });
    setDeletionError('');
    try {
      await noteAttachmentAPI.delete(attachment.id);
      setDeletedPhotos((current) => [...current, photo]);
    } catch (error) {
      setPhotos(noteId, () => previous);
      setDeletionError(t('notesDrawer.photoDeleteFailed'));
      console.error('Error deleting note attachment:', error);
    }
    await refresh(photo);
    pendingIds.current.delete(attachment.id);
  };

  const dismissDeletedPhoto = (attachmentId: number): void => {
    setDeletedPhotos((current) => current.filter((item) => item.attachmentId !== attachmentId));
  };

  const restorePhoto = async (photo: DeletedPhoto): Promise<void> => {
    dismissDeletedPhoto(photo.attachmentId);
    setDeletionError('');
    try {
      await noteAttachmentAPI.restore(photo.attachmentId);
    } catch (error) {
      setDeletionError(t(extractApiErrorCode(error) === 'note_attachment_limit_reached'
        ? 'notesDrawer.photoRestoreLimit'
        : 'notesDrawer.photoRestoreFailed'));
      console.error('Error restoring note attachment:', error);
    }
    await refresh(photo);
  };

  return {
    deletedPhotos,
    deletionError,
    setDeletionError,
    deletePhoto,
    dismissDeletedPhoto,
    restorePhoto,
  };
}
