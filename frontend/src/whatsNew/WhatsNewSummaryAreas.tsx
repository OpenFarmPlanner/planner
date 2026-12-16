import { List, ListItem, Typography } from '@mui/material';
import { useTranslation } from '../i18n';
import type { SupportedLanguage } from '../i18n/languages';
import type { WhatsNewArea } from './types';
import { whatsNewStyles } from './whatsNewStyles';
import { areaText } from './whatsNewText';

interface WhatsNewSummaryAreasProps {
  areas: WhatsNewArea[];
  language: SupportedLanguage;
}

/** The areas of a release summary as a list, in their stored order; plain text only. */
export function WhatsNewSummaryAreas({ areas, language }: WhatsNewSummaryAreasProps) {
  const { t } = useTranslation('navigation');
  return (
    <List disablePadding sx={whatsNewStyles.summaryAreas}>
      {areas.map((area, index) => {
        const { label, text } = areaText(area, language);
        return (
          <ListItem key={index} disableGutters sx={whatsNewStyles.summaryArea}>
            <Typography variant="body2" component="p">
              <Typography component="strong" variant="inherit" sx={{ fontWeight: 600 }}>
                {t('whatsNew.areaLabel', { label })}
              </Typography>
              {' '}
              {text}
            </Typography>
          </ListItem>
        );
      })}
    </List>
  );
}
