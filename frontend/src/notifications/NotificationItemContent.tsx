import { Box, Typography } from '@mui/material';
import type { ReactElement } from 'react';
import { useTranslation } from '../i18n';
import { formatRelativeTime } from '../utils/relativeTime';
import {
  getNotificationMessage,
  getNotificationProposalLabel,
  getNotificationReviewNote,
} from './notificationDisplay';
import { NOTIFICATION_REVIEW_NOTE_SX, NOTIFICATION_UNREAD_DOT_SX } from './notificationStyles';
import type { AppNotification } from '../api/types';

interface NotificationItemContentProps {
  notification: AppNotification;
  /**
   * Whether to reserve and paint the unread dot. On in the bell dropdown and
   * on the history page, which can both show read and unread rows side by
   * side; off in the compact "Mehr" menu, whose rows already carry an icon in
   * that slot and only ever list unread entries.
   */
  showUnreadDot?: boolean;
  /**
   * Whether a moderator's note is shown in full. Only the history page does;
   * the dropdowns clamp it to a few lines and link to the history page, so a
   * long note cannot stretch a menu.
   */
  showFullReviewNote?: boolean;
}

/**
 * The message + relative time of one notification, shared by every surface
 * that lists notifications (bell dropdown, compact "Mehr" menu, history page)
 * so unread emphasis and timestamp formatting cannot drift apart.
 */
export function NotificationItemContent({
  notification,
  showUnreadDot = false,
  showFullReviewNote = false,
}: NotificationItemContentProps): ReactElement {
  const { t, i18n } = useTranslation('notifications');
  const language = i18n.resolvedLanguage ?? i18n.language;
  // Field labels and values inside a message come from the crop library's own
  // diff formatter, which resolves its keys in the `crops` namespace.
  const tCrops = i18n.getFixedT(null, 'crops');
  const reviewNote = getNotificationReviewNote(notification);
  const proposalLabel = getNotificationProposalLabel(notification, t);
  const time = formatRelativeTime(notification.created_at, language);

  const text = (
    <Box sx={{ minWidth: 0 }}>
      <Typography
        variant="body2"
        sx={{ whiteSpace: 'normal', fontWeight: notification.is_read ? 400 : 600 }}
      >
        {getNotificationMessage(notification, t, tCrops)}
      </Typography>
      {reviewNote ? (
        <Box sx={{ mt: 0.5 }}>
          <Typography variant="caption" color="text.secondary" component="p">
            {t('reviewFeedback.label')}
          </Typography>
          <Typography
            variant="body2"
            data-testid="notification-review-note"
            sx={{
              ...NOTIFICATION_REVIEW_NOTE_SX,
              ...(showFullReviewNote ? {} : {
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: 3,
                overflow: 'hidden',
              }),
            }}
          >
            {reviewNote}
          </Typography>
        </Box>
      ) : null}
      <Typography variant="caption" color="text.secondary">
        {proposalLabel ? `${proposalLabel} · ${time}` : time}
      </Typography>
    </Box>
  );

  if (!showUnreadDot) {
    return text;
  }

  return (
    <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1, minWidth: 0, width: '100%' }}>
      <Box
        aria-hidden
        sx={{
          ...NOTIFICATION_UNREAD_DOT_SX,
          bgcolor: notification.is_read ? 'transparent' : 'primary.main',
        }}
      />
      {text}
    </Box>
  );
}
