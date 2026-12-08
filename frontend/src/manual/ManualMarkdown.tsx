import { Alert, Box, Link, Typography } from '@mui/material';
import { Children, isValidElement, useMemo, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import { Link as RouterLink } from 'react-router';
import remarkGfm from 'remark-gfm';
import { manualChapterPath, type ManualLanguage } from './manualChapters';
import { SHORTCUT_REFERENCE_BLOCK, manualHeadingId, parseManualLink } from './manualMarkdown';
import { manualArticleSx, manualInlineCodeSx } from './manualStyles';
import { ShortcutReference } from './ShortcutReference';

/** The visible text of rendered Markdown children, for heading anchors. */
function textOf(children: ReactNode): string {
  return Children.toArray(children).map((child) => {
    if (typeof child === 'string' || typeof child === 'number') return String(child);
    if (isValidElement<{ children?: ReactNode }>(child)) return textOf(child.props.children);
    return '';
  }).join('');
}

function isShortcutReferenceBlock(node: unknown): boolean {
  const code = (node as { children?: Array<{ tagName?: string; properties?: { className?: unknown } }> } | undefined)
    ?.children?.[0];
  const classNames = code?.tagName === 'code' ? code.properties?.className : undefined;
  return Array.isArray(classNames) && classNames.includes(`language-${SHORTCUT_REFERENCE_BLOCK}`);
}

/** Keeps the manual's own `manual:` links, which react-markdown would otherwise drop as unsafe. */
function manualUrlTransform(url: string): string {
  return parseManualLink(url) ? url : defaultUrlTransform(url);
}

function buildComponents(language: ManualLanguage): Components {
  return {
    h2: ({ children }) => (
      <Typography variant="h5" component="h2" id={manualHeadingId(textOf(children))} sx={{ mt: 5, mb: 1.5, fontWeight: 600 }}>
        {children}
      </Typography>
    ),
    h3: ({ children }) => (
      <Typography variant="h6" component="h3" id={manualHeadingId(textOf(children))} sx={{ mt: 3, mb: 1, fontWeight: 600 }}>
        {children}
      </Typography>
    ),
    p: ({ children }) => <Typography sx={{ lineHeight: 1.75, mb: 2 }}>{children}</Typography>,
    a: ({ href, children }) => {
      const target = parseManualLink(href);
      if (target) {
        const path = manualChapterPath(target.chapter, language);
        return (
          <Link component={RouterLink} to={target.section ? `${path}#${target.section}` : path}>
            {children}
          </Link>
        );
      }
      if (href?.startsWith('#')) return <Link href={href}>{children}</Link>;
      return (
        <Link href={href} target="_blank" rel="noopener noreferrer">
          {children}
        </Link>
      );
    },
    code: ({ children }) => <Box component="code" sx={manualInlineCodeSx}>{children}</Box>,
    pre: ({ node, children }) => (
      isShortcutReferenceBlock(node) ? <ShortcutReference /> : <Box component="pre" sx={{ overflowX: 'auto' }}>{children}</Box>
    ),
    blockquote: ({ children }) => (
      <Alert severity="info" variant="outlined" sx={{ mb: 2, '& .MuiAlert-message > :last-child': { mb: 0 } }}>
        {children}
      </Alert>
    ),
  };
}

interface ManualMarkdownProps {
  markdown: string;
  language: ManualLanguage;
}

/** A manual chapter's Markdown in the public pages' reading style. */
export function ManualMarkdown({ markdown, language }: ManualMarkdownProps): ReactElement {
  const components = useMemo(() => buildComponents(language), [language]);
  return (
    <Box sx={manualArticleSx}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components} urlTransform={manualUrlTransform}>
        {markdown}
      </ReactMarkdown>
    </Box>
  );
}
