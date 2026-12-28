import {
  Alert,
  Box,
  Button,
  CircularProgress,
  List,
  ListItemButton,
  Pagination,
  Paper,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import ArrowBackOutlinedIcon from '@mui/icons-material/ArrowBackOutlined';
import { useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import type { MouseEvent, ReactElement } from 'react';
import PageContainer from '../../components/layout/PageContainer';
import EmptyStateCard from '../../components/project/EmptyStateCard';
import { useTranslation } from '../../i18n';
import type { RootLayoutOutletContext } from '../../navigation/topbarTypes';
import { MarkAllNotificationsReadButton } from '../MarkAllNotificationsReadButton';
import {
  NOTIFICATION_FILTER_PARAM,
  resolveNotificationFilter,
  type NotificationHistoryFilter,
} from '../notificationDisplay';
import { NotificationItemContent } from '../NotificationItemContent';
import { useNotificationHistory } from '../useNotificationHistory';
import { useMarkAllNotificationsRead, useNotificationSelection } from '../useNotifications';
import type { AppNotification } from '../../api/types';

/**
 * The complete notification archive, read and unread alike, with an optional
 * account-wide unread filter stored in the URL (`?filter=unread`).
 *
 * The full-topbar bell dropdown is a compact "what is new" preview, while the
 * compact More menu links straight here (pre-filtered to unread when there are
 * any). Rows behave identically to dropdown rows — mark exactly that one as
 * read, then open what it refers to — through the same
 * `useNotificationSelection`. Rows marked read while the unread filter is active
 * stay in place in the read style until the list is loaded again.
 */
export default function NotificationHistoryPage(): ReactElement {
  const { t } = useTranslation('notifications');
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const filter = resolveNotificationFilter(searchParams);
  // The topbar's controller: marking read here has to move the bell's badge
  // too. Optional like every other page's outlet access — the page still marks
  // rows read on its own if it is ever rendered outside the layout.
  const outletContext = useOutletContext<RootLayoutOutletContext | null>();
  const controller = outletContext?.notifications ?? null;
  const history = useNotificationHistory(controller?.allReadVersion, filter);
  const selectNotification = useNotificationSelection(controller);
  const markAllRead = useMarkAllNotificationsRead(controller);
  // The badge's count decides whether there is anything left to mark — the
  // action covers exactly what the badge counts, not just this page's rows.
  const unreadCount = controller?.unreadCount ?? history.unreadCount;

  const handleFilterChange = (
    _event: MouseEvent<HTMLElement>,
    nextFilter: NotificationHistoryFilter | null,
  ): void => {
    if (nextFilter === null || nextFilter === filter) {
      return;
    }
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      if (nextFilter === 'unread') {
        next.set(NOTIFICATION_FILTER_PARAM, 'unread');
      } else {
        next.delete(NOTIFICATION_FILTER_PARAM);
      }
      return next;
    }, { replace: true });
  };

  const handleMarkAllRead = async (): Promise<void> => {
    if (await markAllRead()) {
      history.applyAllRead();
    }
  };

  const handleSelect = (notification: AppNotification): void => {
    history.applyRead(notification);
    selectNotification(notification);
  };

  // The page is opened from a dropdown available on every page, so there is no
  // one destination "back" always means — the previous entry is it. On a direct
  // open (bookmark, link, new tab) there is none: react-router marks that first
  // entry with the key 'default', and the dashboard is the app's home from
  // there, so the control is never dead.
  const handleBack = (): void => {
    if (location.key !== 'default') {
      void navigate(-1);
      return;
    }
    void navigate('/app/dashboard');
  };

  // MUI asks for a label per item type, ellipsis items included; those carry no
  // accessible name of their own, so they must not get a missing translation
  // key as one.
  const getPaginationItemAriaLabel = (
    type: 'page' | 'first' | 'last' | 'next' | 'previous' | 'start-ellipsis' | 'end-ellipsis',
    page: number | null,
  ): string => {
    if (type === 'page' && page !== null) {
      return t('history.pageAriaLabel', { page });
    }
    if (type === 'next' || type === 'previous') {
      return t(`history.${type}PageAriaLabel`);
    }
    return '';
  };

  const isEmpty = !history.isLoading && !history.hasError && history.totalCount === 0;

  return (
    <PageContainer variant="standardCenteredPage">
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
        gap: 1, mb: 1.5, px: { xs: 2, sm: 0 } }}>
        <Button size="small" variant="text" startIcon={<ArrowBackOutlinedIcon />} onClick={handleBack}>
          {t('history.back')}
        </Button>
        <MarkAllNotificationsReadButton
          unreadCount={unreadCount}
          isPending={controller?.isMarkingAllRead ?? false}
          onClick={() => { void handleMarkAllRead(); }}
        />
      </Box>

      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap',
        gap: 1, mb: 2, px: { xs: 2, sm: 0 } }}>
        <ToggleButtonGroup
          exclusive
          size="small"
          color="primary"
          value={filter}
          onChange={handleFilterChange}
          aria-label={t('history.filter.ariaLabel')}
          sx={{ '& .MuiToggleButton-root': { minHeight: 38, px: 1.75, textTransform: 'none', fontWeight: 600 } }}
        >
          <ToggleButton value="all">{t('history.filter.all')}</ToggleButton>
          <ToggleButton value="unread">{t('history.filter.unread')}</ToggleButton>
        </ToggleButtonGroup>
        {history.unreadCount > 0 ? (
          <Typography variant="body2" color="text.secondary">
            {t('history.unreadSubtitle', { unread: history.unreadCount })}
          </Typography>
        ) : null}
      </Box>

      {history.hasError ? <Alert severity="error">{t('bell.loadError')}</Alert> : null}

      {history.isLoading ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
          <CircularProgress size={24} />
        </Box>
      ) : null}

      {isEmpty ? (
        filter === 'unread' ? (
          <Paper variant="outlined" sx={{ borderRadius: 2, px: 2, py: 3, textAlign: 'center' }}>
            <Typography variant="body2" color="text.secondary">{t('bell.noUnread')}</Typography>
          </Paper>
        ) : (
          <EmptyStateCard
            title={t('history.emptyTitle')}
            description={t('history.emptyDescription')}
          />
        )
      ) : null}

      {!history.isLoading && !history.hasError && history.notifications.length > 0 ? (
        <Paper variant="outlined" sx={{ borderRadius: 2 }}>
          <List disablePadding>
            {history.notifications.map((notification) => (
              <ListItemButton
                key={notification.id}
                onClick={() => handleSelect(notification)}
                sx={{
                  alignItems: 'flex-start',
                  px: 2,
                  py: 1.25,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                  '&:last-of-type': { borderBottom: 'none' },
                }}
              >
                <NotificationItemContent notification={notification} showUnreadDot showFullReviewNote />
              </ListItemButton>
            ))}
          </List>
        </Paper>
      ) : null}

      {history.pageCount > 1 ? (
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: 2 }}>
          <Pagination
            count={history.pageCount}
            page={history.page}
            onChange={(_event, page) => history.goToPage(page)}
            color="primary"
            size="small"
            getItemAriaLabel={getPaginationItemAriaLabel}
          />
        </Box>
      ) : null}
    </PageContainer>
  );
}
