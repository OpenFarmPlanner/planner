import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupportedLanguage } from '../i18n/languages';
import { readWhatsNewFeed } from './whatsNewApi';
import type { WhatsNewFeed } from './types';
import { useWhatsNew } from './whatsNewContext';

export type WhatsNewFeedState = { status: 'loading' } | { status: 'error' } | { status: 'ready'; feed: WhatsNewFeed };

type Result = { key: string; feed: WhatsNewFeed | null };

/**
 * Load the history (mount it only while the history is open) and acknowledge
 * exactly the unread entries of this snapshot; later content stays unread.
 */
export function useWhatsNewFeed(language: SupportedLanguage) {
  const whatsNew = useWhatsNew();
  const account = whatsNew?.account ?? null;
  const markSeen = useRef(whatsNew?.markSeen);
  useEffect(() => { markSeen.current = whatsNew?.markSeen; });
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const key = `${account}:${language}:${attempt}`;

  useEffect(() => {
    if (account === null) return;
    let active = true;
    readWhatsNewFeed(account, language).then(feed => {
      if (!active) return;
      setResult({ key, feed });
      const unread = feed.releases.flatMap(release => release.entries).filter(entry => entry.unread);
      void markSeen.current?.(unread.map(entry => entry.id)).catch(() => undefined);
    }, () => { if (active) setResult({ key, feed: null }); });
    return () => { active = false; };
  }, [account, key, language]);

  const retry = useCallback(() => setAttempt(value => value + 1), []);
  let state: WhatsNewFeedState = { status: 'loading' };
  if (result?.feed) state = { status: 'ready', feed: result.feed };
  else if (result?.key === key) state = { status: 'error' };
  return { state, retry };
}
