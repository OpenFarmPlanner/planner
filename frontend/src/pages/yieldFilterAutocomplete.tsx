import { autocompleteClasses, Chip } from '@mui/material';
import type { AutocompleteRenderValueGetItemProps } from '@mui/material/Autocomplete';

/**
 * Keeps a multi-select filter Autocomplete on one line in both focused and
 * unfocused states so chip wrapping never shifts controls below on blur (#2953).
 */
export const singleLineFilterAutocompleteSx = {
  '& .MuiAutocomplete-clearIndicator': { visibility: 'visible' },
  [`& .${autocompleteClasses.inputRoot}`]: { flexWrap: 'nowrap' },
  [`& .MuiChip-root.${autocompleteClasses.tag}`]: { minWidth: 0, flexShrink: 1 },
  [`& span.${autocompleteClasses.tag}`]: { flexShrink: 0, whiteSpace: 'nowrap' },
  [`&:not(.Mui-focused) .${autocompleteClasses.input}`]: { minWidth: 0 },
} as const;

/**
 * Renders at most `limitTags` selected chips plus a `+N` counter regardless of
 * focus state, avoiding MUI's built-in `limitTags` expansion on focus (#2953).
 */
export function renderLimitedFilterTags<T>(
  limitTags: number,
  getLabel: (item: T) => string,
) {
  return (
    value: T[],
    getItemProps: AutocompleteRenderValueGetItemProps<true>,
    ownerState: { size?: 'small' | 'medium' },
  ) => {
    const visible = value.slice(0, limitTags);
    const more = value.length - visible.length;
    const tagClassName = ownerState.size === 'small'
      ? `${autocompleteClasses.tag} ${autocompleteClasses.tagSizeSmall}`
      : autocompleteClasses.tag;
    return [
      ...visible.map((item, index) => {
        const { key, ...itemProps } = getItemProps({ index });
        return (
          <Chip
            key={key}
            size={ownerState.size}
            label={getLabel(item)}
            {...itemProps}
          />
        );
      }),
      ...(more > 0 ? [<span key="more" className={tagClassName}>+{more}</span>] : []),
    ];
  };
}
