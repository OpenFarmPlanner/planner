import { Box, Button, Stack, Typography } from '@mui/material';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { useTranslation } from '../i18n';
import type { ParcelPlaceholderKind } from './graphicalAreaGeometry';

export interface GraphicalParcelPlaceholderNoticeProps {
  kind: ParcelPlaceholderKind;
  canEditAreas: boolean;
  /** Shown in Planning mode for members with area-edit permission; switches to Edit areas and focuses the first missing dimension input. */
  onEnterDimensions?: () => void;
}

/**
 * Neutral sidebar notice for an unmeasured parcel placeholder (#2631).
 * Rendered in both Planning and Edit areas modes; never styled as a warning.
 */
export function GraphicalParcelPlaceholderNotice({
  kind,
  canEditAreas,
  onEnterDimensions,
}: GraphicalParcelPlaceholderNoticeProps) {
  const { t } = useTranslation('fields');

  return (
    <Box
      role="status"
      data-testid="parcel-placeholder-notice"
      data-placeholder-kind={kind}
      sx={{
        p: 1.25,
        borderRadius: 1.5,
        border: '1px solid',
        borderColor: 'divider',
        bgcolor: 'action.hover',
      }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <InfoOutlinedIcon
          aria-hidden
          fontSize="small"
          sx={{ color: 'text.secondary', mt: 0.25, flexShrink: 0 }}
        />
        <Stack spacing={0.75} sx={{ minWidth: 0, flex: 1 }}>
          <Typography variant="subtitle2" sx={{ fontWeight: 600, lineHeight: 1.3 }}>
            {t(`graphical.placeholder.notice.title.${kind}`)}
          </Typography>
          <Typography variant="body2" color="text.secondary" sx={{ lineHeight: 1.4 }}>
            {t(
              canEditAreas
                ? 'graphical.placeholder.notice.editableBody'
                : 'graphical.placeholder.notice.readOnlyBody',
            )}
          </Typography>
          {canEditAreas && onEnterDimensions && (
            <Box>
              <Button
                size="small"
                variant="outlined"
                onClick={onEnterDimensions}
                sx={{ minHeight: 40 }}
              >
                {t('graphical.placeholder.notice.enterDimensions')}
              </Button>
            </Box>
          )}
        </Stack>
      </Stack>
    </Box>
  );
}
