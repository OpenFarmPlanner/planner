import CloseIcon from '@mui/icons-material/Close';
import {
  Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, List, ListItem, Typography,
} from '@mui/material';
import { useTranslation } from '../i18n';
import type { WhatsNewEntry } from './types';
import { WhatsNewEntryContent } from './WhatsNewEntryContent';
import { whatsNewLanguage } from './whatsNewText';

interface WhatsNewOverviewDialogProps {
  open: boolean;
  entries: WhatsNewEntry[];
  onClose: () => void;
  onReadMore: () => void;
}

/** The compact, dismissible overview of at most three highlights. */
export function WhatsNewOverviewDialog({ open, entries, onClose, onReadMore }: WhatsNewOverviewDialogProps) {
  const { t, i18n } = useTranslation(['navigation', 'common']);
  const language = whatsNewLanguage(i18n.language);
  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="xs" aria-labelledby="whats-new-overview-title">
      <DialogTitle id="whats-new-overview-title" sx={{ pr: 6 }}>
        {t('navigation:whatsNew.title')}
        <IconButton aria-label={t('common:actions.close')} onClick={onClose} size="small"
          sx={{ position: 'absolute', top: 8, right: 8 }}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </DialogTitle>
      <DialogContent>
        <List disablePadding>
          {entries.map(entry => (
            <ListItem key={entry.id} disableGutters sx={{ display: 'block', py: 1 }}>
              <Typography variant="overline" color="text.secondary" component="p" sx={{ lineHeight: 1.5 }}>
                {t(`navigation:whatsNew.categories.${entry.category}`)}
              </Typography>
              <WhatsNewEntryContent entry={{ ...entry, unread: false }} language={language} />
            </ListItem>
          ))}
        </List>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common:actions.close')}</Button>
        <Button variant="contained" onClick={onReadMore} autoFocus>{t('navigation:whatsNew.readMore')}</Button>
      </DialogActions>
    </Dialog>
  );
}
