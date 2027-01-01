import { useCallback, useState } from 'react';
import type { CalendarMode } from './ganttChartState';

const STORAGE_PREFIX = 'calendarSearch.';

type SearchTexts = Record<CalendarMode, string>;

const EMPTY_TEXTS: SearchTexts = { occupancy: '', seedlings: '' };

// Kept for the browser tab's session like useGrowingAreaSearch: a search that
// came back days later would hide data without the user noticing.
function readStoredTexts(projectId: number | null): SearchTexts {
  if (projectId === null) return EMPTY_TEXTS;
  try {
    const parsed = JSON.parse(sessionStorage.getItem(`${STORAGE_PREFIX}${projectId}`) ?? '{}') as
      Partial<Record<CalendarMode, unknown>> | null;
    return {
      occupancy: typeof parsed?.occupancy === 'string' ? parsed.occupancy : '',
      seedlings: typeof parsed?.seedlings === 'string' ? parsed.seedlings : '',
    };
  } catch {
    return EMPTY_TEXTS;
  }
}

function writeStoredTexts(projectId: number | null, texts: SearchTexts): void {
  if (projectId === null) return;
  try {
    sessionStorage.setItem(`${STORAGE_PREFIX}${projectId}`, JSON.stringify(texts));
  } catch { /* Storage may be disabled. */ }
}

/** The field view's and the propagation view's search texts, per project and tab. */
export function useCalendarSearchText(projectId: number | null) {
  const [state, setState] = useState(() => ({ projectId, texts: readStoredTexts(projectId) }));
  // Reset during render so no frame is filtered by another project's search.
  if (state.projectId !== projectId) {
    setState({ projectId, texts: readStoredTexts(projectId) });
  }

  const setSearchText = useCallback((mode: CalendarMode, text: string): void => {
    setState((current) => ({ projectId, texts: { ...current.texts, [mode]: text } }));
    writeStoredTexts(projectId, { ...readStoredTexts(projectId), [mode]: text });
  }, [projectId]);
  const setOccupancySearchText = useCallback(
    (text: string) => setSearchText('occupancy', text), [setSearchText],
  );
  const setSeedlingSearchText = useCallback(
    (text: string) => setSearchText('seedlings', text), [setSearchText],
  );

  return {
    occupancySearchText: state.texts.occupancy,
    setOccupancySearchText,
    seedlingSearchText: state.texts.seedlings,
    setSeedlingSearchText,
  };
}
