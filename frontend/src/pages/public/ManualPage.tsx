import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Alert, Box, Button, Container, Link, List, ListItemButton, Stack, Typography } from '@mui/material';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { Link as RouterLink, useLocation } from 'react-router';
import MarketingTopbar from '../../components/layout/MarketingTopbar';
import { usePublicSession } from '../../auth/usePublicSession';
import PublicFooter from '../../components/layout/PublicFooter';
import { useTranslation } from '../../i18n';
import {
  MANUAL_CHAPTER_IDS,
  manualChapterKey,
  manualChapterPath,
  type ManualChapterId,
  type ManualLanguage,
} from '../../manual/manualChapters';
import { ManualMarkdown } from '../../manual/ManualMarkdown';
import { MANUAL_READING_WIDTH, manualArticleSx, manualNavSx } from '../../manual/manualStyles';
import { useManualChapter, useManualSearch } from '../../manual/useManualContent';
import { PageSearchField } from '../../search/PageSearchField';
import { SearchHighlightedText } from '../../search/SearchHighlightedText';
import { tokenizeSearchQuery } from '../../search/searchText';
import { usePublicPageLanguage } from '../../seo/usePublicPagePath';
import { earlySearchText, restoreEarlySearchFocus } from '../../startup/earlySearchField';

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** A malformed escape in a hand-typed URL fragment must not crash the page. */
function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const chapterTitleKey = (chapter: ManualChapterId) => `manual.chapters.${manualChapterKey(chapter)}.title`;
const chapterDescriptionKey = (chapter: ManualChapterId) => `manual.chapters.${manualChapterKey(chapter)}.description`;

interface ChapterNavProps {
  chapter: ManualChapterId;
  language: ManualLanguage;
  t: Translate;
  onNavigate: () => void;
}

function ChapterNav({ chapter, language, t, onNavigate }: ChapterNavProps): ReactElement {
  return (
    <List dense disablePadding>
      {MANUAL_CHAPTER_IDS.map((item) => (
        <ListItemButton
          key={item}
          component={RouterLink}
          to={manualChapterPath(item, language)}
          onClick={onNavigate}
          selected={item === chapter}
          aria-current={item === chapter ? 'page' : undefined}
          sx={{ borderRadius: 1 }}
        >
          {t(chapterTitleKey(item))}
        </ListItemButton>
      ))}
    </List>
  );
}

interface SearchResultsProps {
  query: string;
  language: ManualLanguage;
  t: Translate;
  onNavigate: () => void;
}

function SearchResults({ query, language, t, onNavigate }: SearchResultsProps): ReactElement {
  const results = useManualSearch(language, query);
  const terms = tokenizeSearchQuery(query);
  return (
    <Box component="section" aria-labelledby="manual-search-results-title" sx={manualArticleSx}>
      <Typography id="manual-search-results-title" variant="h5" component="h1" sx={{ fontWeight: 600, mb: 1 }}>
        {t('manual.searchResultsTitle')}
      </Typography>
      <Box role="status" sx={{ mb: 2 }}>
        {results.status === 'loading' && <Typography color="text.secondary">{t('manual.searchLoading')}</Typography>}
        {results.status === 'error' && <Alert severity="error">{t('manual.loadError')}</Alert>}
        {results.status === 'ready' && (
          <Typography color="text.secondary">
            {results.value.length === 0
              ? t('manual.searchEmpty', { query: query.trim() })
              : t('manual.searchResultCount', { count: results.value.length })}
          </Typography>
        )}
      </Box>
      {results.status === 'ready' && results.value.length > 0 && (
        <Stack component="ol" spacing={2} sx={{ listStyle: 'none', p: 0, m: 0 }}>
          {results.value.map(({ entry, excerpt }, position) => {
            const path = manualChapterPath(entry.chapter, language);
            return (
              <Box component="li" key={`${entry.chapter}#${entry.anchor ?? ''}#${position}`}>
                <Link
                  component={RouterLink}
                  to={entry.anchor ? `${path}#${entry.anchor}` : path}
                  onClick={onNavigate}
                  sx={{ fontWeight: 600 }}
                >
                  <SearchHighlightedText
                    text={entry.heading ? `${entry.chapterTitle} › ${entry.heading}` : entry.chapterTitle}
                    terms={terms}
                  />
                </Link>
                {excerpt && (
                  <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                    <SearchHighlightedText text={excerpt} terms={terms} />
                  </Typography>
                )}
              </Box>
            );
          })}
        </Stack>
      )}
    </Box>
  );
}

function ChapterPager({ chapter, language, t }: { chapter: ManualChapterId; language: ManualLanguage; t: Translate }) {
  const index = MANUAL_CHAPTER_IDS.indexOf(chapter);
  const previous = index > 0 ? MANUAL_CHAPTER_IDS[index - 1] : null;
  const next = index < MANUAL_CHAPTER_IDS.length - 1 ? MANUAL_CHAPTER_IDS[index + 1] : null;
  const pagerLink = (target: ManualChapterId, label: string, align: 'left' | 'right') => (
    <Link
      component={RouterLink}
      to={manualChapterPath(target, language)}
      underline="hover"
      sx={{ display: 'block', textAlign: align, ml: align === 'right' ? 'auto' : 0 }}
    >
      <Typography variant="body2" color="text.secondary" component="span" sx={{ display: 'block' }}>{label}</Typography>
      <Typography component="span" sx={{ display: 'block', fontWeight: 600 }}>{t(chapterTitleKey(target))}</Typography>
    </Link>
  );
  return (
    <Box
      component="nav"
      aria-label={t('manual.pagerLabel')}
      sx={{ display: 'flex', gap: 2, mt: 6, pt: 3, borderTop: 1, borderColor: 'divider', maxWidth: MANUAL_READING_WIDTH }}
    >
      {previous && pagerLink(previous, t('manual.previous'), 'left')}
      {next && pagerLink(next, t('manual.next'), 'right')}
    </Box>
  );
}

function ChapterOverview({ language, t }: { language: ManualLanguage; t: Translate }): ReactElement {
  return (
    <Box component="section" aria-labelledby="manual-chapters-title" sx={{ maxWidth: MANUAL_READING_WIDTH, mt: 4 }}>
      <Typography id="manual-chapters-title" variant="h5" component="h2" sx={{ fontWeight: 600, mb: 2 }}>
        {t('manual.chaptersTitle')}
      </Typography>
      <Stack component="ul" spacing={2} sx={{ listStyle: 'none', p: 0, m: 0 }}>
        {MANUAL_CHAPTER_IDS.filter((item) => item !== 'overview').map((item) => (
          <Box component="li" key={item}>
            <Link component={RouterLink} to={manualChapterPath(item, language)} sx={{ fontWeight: 600 }}>
              {t(chapterTitleKey(item))}
            </Link>
            <Typography variant="body2" color="text.secondary">{t(chapterDescriptionKey(item))}</Typography>
          </Box>
        ))}
      </Stack>
    </Box>
  );
}

function ChapterArticle({ chapter, language, t }: { chapter: ManualChapterId; language: ManualLanguage; t: Translate }) {
  const content = useManualChapter(language, chapter);
  const { hash } = useLocation();
  useEffect(() => {
    if (content.status !== 'ready') return;
    const target = hash ? document.getElementById(safeDecode(hash.slice(1))) : null;
    if (target) target.scrollIntoView();
    else window.scrollTo({ top: 0 });
  }, [content.status, hash]);

  if (content.status === 'error') return <Alert severity="error">{t('manual.loadError')}</Alert>;
  // The title appears together with its text, so a prerendered page always carries both.
  if (content.status === 'loading') return <Box sx={{ minHeight: '60vh' }} />;
  return (
    <Box component="article">
      {chapter !== 'overview' && (
        <Typography variant="overline" color="primary" sx={{ fontWeight: 700 }}>
          {t('manual.chapters.overview.title')}
        </Typography>
      )}
      <Typography
        variant="h3"
        component="h1"
        sx={{ fontWeight: 600, lineHeight: 1.2, fontSize: { xs: '1.8rem', sm: '2.25rem' }, overflowWrap: 'anywhere', mb: 3 }}
      >
        {t(chapterTitleKey(chapter))}
      </Typography>
      <ManualMarkdown markdown={content.value} language={language} />
      {chapter === 'overview' && <ChapterOverview language={language} t={t} />}
      <ChapterPager chapter={chapter} language={language} t={t} />
    </Box>
  );
}

/**
 * The public user manual (#2346): one page per chapter in every language,
 * with the chapter list, a search across all chapters and links to the
 * neighbouring chapters.
 */
export default function ManualPage({ chapter }: { chapter: ManualChapterId }): ReactElement {
  const { t } = useTranslation('home');
  const session = usePublicSession();
  const language = usePublicPageLanguage();
  const [query, setQuery] = useState(earlySearchText);
  const searchInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => restoreEarlySearchFocus(searchInputRef.current), []);
  const [contentsOpen, setContentsOpen] = useState(false);
  const closeNavigation = () => {
    setQuery('');
    setContentsOpen(false);
  };

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', bgcolor: 'background.default' }}>
      <MarketingTopbar session={session} />
      <Box component="main" sx={{ flex: 1 }}>
        <Container
          maxWidth="lg"
          sx={{
            py: { xs: 3, md: 6 },
            display: 'grid',
            gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '16rem minmax(0, 1fr)' },
            columnGap: 6,
            rowGap: 3,
          }}
        >
          <Box component="nav" aria-label={t('manual.navLabel')} sx={manualNavSx}>
            <PageSearchField
              value={query}
              onChange={setQuery}
              onClear={() => setQuery('')}
              placeholder={t('manual.searchPlaceholder')}
              ariaLabel={t('manual.searchLabel')}
              clearLabel={t('manual.searchClear')}
              inputRef={searchInputRef}
              sx={{ width: '100%', mb: 1.5 }}
            />
            <Button
              onClick={() => setContentsOpen((open) => !open)}
              aria-expanded={contentsOpen}
              aria-controls="manual-chapter-list"
              endIcon={<ExpandMoreIcon sx={{ transform: contentsOpen ? 'rotate(180deg)' : 'none' }} />}
              sx={{ display: { xs: 'inline-flex', md: 'none' } }}
            >
              {t('manual.contents')}
            </Button>
            <Box id="manual-chapter-list" sx={{ display: { xs: contentsOpen ? 'block' : 'none', md: 'block' } }}>
              <ChapterNav chapter={chapter} language={language} t={t} onNavigate={closeNavigation} />
            </Box>
          </Box>
          <Box sx={{ minWidth: 0 }}>
            {query.trim()
              ? <SearchResults query={query} language={language} t={t} onNavigate={closeNavigation} />
              : <ChapterArticle chapter={chapter} language={language} t={t} />}
          </Box>
        </Container>
      </Box>
      <PublicFooter />
    </Box>
  );
}
