import { useSyncExternalStore } from 'react';
import { startOfDay } from 'date-fns';
import { bedTaskDateBounds } from './bedTaskUrgency';

const localDayStart = () => startOfDay(new Date()).getTime();

function subscribeToLocalDay(notify: () => void) {
  let timer: number;
  const refresh = () => {
    window.clearTimeout(timer);
    const now = new Date();
    const nextMidnight = new Date(now);
    nextMidnight.setHours(24, 0, 0, 0);
    timer = window.setTimeout(refresh, nextMidnight.getTime() - now.getTime());
    notify();
  };
  refresh();
  window.addEventListener('focus', refresh);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('focus', refresh);
  };
}

/** Keep an open Graphic and its task list current when the local calendar day changes. */
export function useBedTaskDateBounds() {
  const dayStart = useSyncExternalStore(subscribeToLocalDay, localDayStart, localDayStart);
  return bedTaskDateBounds(new Date(dayStart));
}
