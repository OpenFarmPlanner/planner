import { Alert, Button, FormControl, FormControlLabel, FormLabel, Radio, RadioGroup, Stack, Typography } from '@mui/material';
import { isAxiosError } from 'axios';
import { useState } from 'react';
import { DisabledActionTooltip } from '../components/DisabledActionTooltip';
import { SettingsSection } from '../components/settings/SettingsSection';
import { settingsActionButtonSx } from '../components/settings/settingsStyles';
import { DEFAULT_TABULAR_FORMAT, readExportFormat, saveExportFormat, TABULAR_FORMATS, TabularSizeError, type TabularFormat } from '../export/tabularFormats';
import { useTranslation } from '../i18n';
import { downloadProjectSpreadsheet } from '../projects/projectTabularExport';
import { showGlobalSnackbar } from '../utils/globalSnackbar';

const STORAGE_KEY = 'ofp.project.exportFormat';
const formatKeys = { ods: 'crops:export.formatOds', xlsx: 'crops:export.formatXlsx', csv: 'tabular.csv' };

export function ProjectExportSection({ projectId, openHistory }: { projectId: number; openHistory?: () => void }) {
  const { t } = useTranslation('projectInvitations');
  const [format, setFormat] = useState(() => readExportFormat(STORAGE_KEY, TABULAR_FORMATS, DEFAULT_TABULAR_FORMAT));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function download() {
    setBusy(true);
    setError('');
    try {
      await downloadProjectSpreadsheet(projectId, format, t);
      saveExportFormat(STORAGE_KEY, format);
      showGlobalSnackbar({ message: t('crops:export.success'), severity: 'success' });
    } catch (reason) {
      const tooLarge = reason instanceof TabularSizeError || (isAxiosError(reason) && reason.response?.status === 413);
      setError(t(tooLarge ? 'tabular.limit' : 'tabular.error'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection id="project-export" title={t('tabular.title')}>
      <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
        <FormControl disabled={busy}>
          <FormLabel id="project-export-format">{t('crops:export.formatLabel')}</FormLabel>
          <RadioGroup aria-labelledby="project-export-format" value={format} onChange={(_, value) => setFormat(value as TabularFormat)}>
            {TABULAR_FORMATS.map(option => (
              <FormControlLabel key={option} value={option} control={<Radio size="small" />} label={t(formatKeys[option])} />
            ))}
          </RadioGroup>
        </FormControl>
        {error && <Alert severity="error">{error}</Alert>}
        <DisabledActionTooltip title={busy ? t('common:disabledReasons.busy') : ''}>
          <Button variant="outlined" disabled={busy} onClick={() => void download()} sx={settingsActionButtonSx}>
            {t('crops:export.submit')}
          </Button>
        </DisabledActionTooltip>
        <Typography variant="body2" color="text.secondary">{t('tabular.history')}</Typography>
        {openHistory && <Button onClick={openHistory} sx={settingsActionButtonSx}>{t('navigation:commandPalette.commands.openVersionHistory')}</Button>}
      </Stack>
    </SettingsSection>
  );
}
