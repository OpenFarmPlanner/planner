import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, Link, Typography, type TypographyProps } from '@mui/material';
import OpenInNewOutlinedIcon from '@mui/icons-material/OpenInNewOutlined';

import { AppTooltip } from '../AppTooltip';
import { formatShortUrlLabel, parseLinkifiedSegments } from './linkifiedText';

export interface ExpandableLinkifiedTextProps {
  text: string;
  showMoreLabel: string;
  showLessLabel: string;
  formatPageLink?: (host: string, page: string) => string;
  maxLines?: number;
  variant?: TypographyProps['variant'];
  color?: TypographyProps['color'];
}

/**
 * Renders free-text notes with shortened clickable `http(s)` links and an inline
 * "Show more" / "Show less" toggle when the text actually overflows `maxLines` (#2572).
 * Links clipped into hidden lines while collapsed are removed from keyboard tab order.
 */
export function ExpandableLinkifiedText({
  text,
  showMoreLabel,
  showLessLabel,
  formatPageLink,
  maxLines = 2,
  variant = 'body2',
  color = 'text.secondary',
}: ExpandableLinkifiedTextProps) {
  const contentId = useId();
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [expandedText, setExpandedText] = useState<string | null>(null);
  const [overflows, setOverflows] = useState(false);

  const expanded = expandedText === text;
  const segments = useMemo(() => parseLinkifiedSegments(text), [text]);

  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) return;

    const syncOverflowAndLinkFocus = () => {
      const links = element.querySelectorAll<HTMLAnchorElement>('a[href]');
      if (expanded) {
        for (const anchor of links) {
          anchor.removeAttribute('tabindex');
          anchor.removeAttribute('aria-hidden');
          anchor.style.pointerEvents = '';
        }
        return;
      }

      const isOverflowing = element.scrollHeight > element.clientHeight + 1;
      setOverflows(isOverflowing);

      const containerRect = element.getBoundingClientRect();
      const canMeasureClip = containerRect.height > 0;
      for (const anchor of links) {
        if (!isOverflowing || !canMeasureClip) {
          anchor.removeAttribute('tabindex');
          anchor.removeAttribute('aria-hidden');
          anchor.style.pointerEvents = '';
          continue;
        }
        const clientRects = Array.from(anchor.getClientRects()).filter(rect => rect.width > 0 || rect.height > 0);
        const rects = clientRects.length > 0 ? clientRects : [anchor.getBoundingClientRect()];
        const hiddenBelowClamp = rects.every(rect => rect.top >= containerRect.bottom - 1);
        if (hiddenBelowClamp) {
          anchor.tabIndex = -1;
          anchor.setAttribute('aria-hidden', 'true');
          anchor.style.pointerEvents = 'none';
        } else {
          anchor.removeAttribute('tabindex');
          anchor.removeAttribute('aria-hidden');
          anchor.style.pointerEvents = '';
        }
      }
    };

    syncOverflowAndLinkFocus();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(syncOverflowAndLinkFocus);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, expanded, maxLines]);

  const showToggle = overflows || expanded;

  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography
        ref={contentRef}
        id={contentId}
        component="div"
        variant={variant}
        color={color}
        sx={{
          whiteSpace: 'pre-wrap',
          overflowWrap: 'anywhere',
          ...(expanded
            ? {}
            : {
              display: '-webkit-box',
              WebkitLineClamp: maxLines,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }),
        }}
      >
        {segments.map((segment, index) => {
          if (segment.kind === 'text') {
            return <Fragment key={index}>{segment.text}</Fragment>;
          }
          const shortLabel = formatShortUrlLabel(segment, formatPageLink);
          return (
            <AppTooltip key={index} title={segment.href}>
              <Link
                href={segment.href}
                target="_blank"
                rel="noopener noreferrer"
                underline="hover"
                aria-label={`${shortLabel} (${segment.href})`}
                sx={{ display: 'inline', overflowWrap: 'anywhere' }}
              >
                {shortLabel}
                <OpenInNewOutlinedIcon
                  aria-hidden="true"
                  sx={{ fontSize: '0.9em', ml: 0.35, verticalAlign: '-0.125em' }}
                />
              </Link>
            </AppTooltip>
          );
        })}
      </Typography>
      {showToggle ? (
        <Button
          type="button"
          variant="text"
          size="small"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={() => setExpandedText(expanded ? null : text)}
          sx={{
            mt: 0.25,
            ml: -0.5,
            px: 0.5,
            py: 0,
            minWidth: 0,
            minHeight: { xs: 44, sm: 28 },
            '@media (pointer: coarse)': { minHeight: 44 },
            textTransform: 'none',
            fontWeight: 500,
            lineHeight: 1.4,
          }}
        >
          {expanded ? showLessLabel : showMoreLabel}
        </Button>
      ) : null}
    </Box>
  );
}
