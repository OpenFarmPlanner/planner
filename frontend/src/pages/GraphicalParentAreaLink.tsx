import type { MouseEvent } from 'react';
import { Link } from '@mui/material';
import type { HierarchyEntityType } from '../components/hierarchy/details/hierarchyDetailRoutes';
import { useTranslation } from '../i18n';

export interface GraphicalParentArea {
  type: HierarchyEntityType;
  name: string;
  onSelect: (event: MouseEvent<HTMLButtonElement>) => void;
}

/**
 * Shared link to the containing growing area in Graphic inspectors and toolbars (#2742).
 * Acts as the keyboard- and touch-accessible fallback when an area is covered or its name is small.
 */
export function GraphicalParentAreaLink({ parent }: { parent: GraphicalParentArea }) {
  const { t } = useTranslation('fields');
  return (
    <Link
      component="button"
      type="button"
      variant="body2"
      underline="hover"
      onClick={parent.onSelect}
      data-testid="graphical-parent-area-link"
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        alignSelf: 'flex-start',
        textAlign: 'left',
        overflowWrap: 'anywhere',
        minHeight: { xs: 44, md: 28 },
        '@media (pointer: coarse)': { minHeight: 44 },
        py: { xs: 0.5, md: 0.25 },
        verticalAlign: 'baseline',
      }}
    >
      {t(`graphical.objects.parentArea.${parent.type}`, { name: parent.name })}
    </Link>
  );
}
