import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Returns a function whose promise resolves once React has committed a render that includes
 * every update scheduled before the call, so event callbacks read the new state afterwards.
 */
export function useAfterCommit(): () => Promise<void> {
  const [rendered, setRendered] = useState(0);
  const requested = useRef(0);
  const waiting = useRef<Array<{ render: number; resolve: () => void }>>([]);
  useEffect(() => {
    waiting.current = waiting.current.filter(entry => {
      if (entry.render > rendered) return true;
      entry.resolve();
      return false;
    });
  }, [rendered]);
  return useCallback(() => new Promise<void>(resolve => {
    requested.current += 1;
    waiting.current.push({ render: requested.current, resolve });
    // Queued after the pending updates, so the render that applies it applies them too.
    setRendered(requested.current);
  }), []);
}
