import { Box, Button, FormControlLabel, Stack, Switch } from '@mui/material';
import { SettingsSection } from '../components/settings/SettingsSection';
import { useTranslation } from '../i18n';
import { useWhatsNew } from '../whatsNew/whatsNewContext';
import { SectionAlerts } from './accountSettingsCards';
import { actionButtonSx, useSectionSubmit } from './accountSettingsForm';

export const WHATS_NEW_SECTION_ID = 'whats-new';

/** The single account-level opt-out; manual history access always stays available. */
export function AccountSettingsWhatsNewSection() {
  const { t } = useTranslation('account');
  const whatsNew = useWhatsNew();
  const section = useSectionSubmit(t('whatsNew.saved'), t('whatsNew.saveFailed'));
  const status = whatsNew?.status ?? null;

  return (
    <SettingsSection id={WHATS_NEW_SECTION_ID} title={t('whatsNew.title')} description={t('whatsNew.description')}>
      <Stack spacing={2}>
        <SectionAlerts error={section.error} />
        <FormControlLabel
          control={(
            <Switch
              checked={status?.auto_show ?? true}
              disabled={!whatsNew || !status || section.submitting}
              onChange={(_, checked) => { if (whatsNew) void section.submit(() => whatsNew.setAutoShow(checked)); }}
            />
          )}
          label={t('whatsNew.autoShow')}
        />
        <Box>
          <Button variant="outlined" onClick={whatsNew?.openHistory} disabled={!whatsNew} sx={actionButtonSx}>
            {t('whatsNew.openHistory')}
          </Button>
        </Box>
      </Stack>
    </SettingsSection>
  );
}
