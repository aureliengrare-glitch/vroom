import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

export interface PollingState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  /** ISO time of the last successful fetch. */
  fetchedAt: string | null;
  refresh: () => void;
}

/**
 * Fetch now and every `intervalMs` while document.visibilityState === 'visible';
 * pause when hidden, refetch immediately on becoming visible. Aborts in-flight
 * requests on unmount. Live view uses 30_000 ms.
 */
export function usePolling<T>(fetcher: (signal: AbortSignal) => Promise<T>, intervalMs: number): PollingState<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  const abortRef = useRef<AbortController | null>(null);

  const run = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    fetcherRef
      .current(controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setData(result);
        setError(null);
        setLoading(false);
        setFetchedAt(new Date().toISOString());
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err : new Error(String(err)));
        setLoading(false);
      });
  }, []);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const startTimer = () => {
      if (timer !== null || intervalMs <= 0) return;
      timer = setInterval(() => {
        if (document.visibilityState === 'visible') run();
      }, intervalMs);
    };

    const stopTimer = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        run();
        startTimer();
      } else {
        stopTimer();
      }
    };

    run();
    if (document.visibilityState === 'visible') startTimer();
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      stopTimer();
      abortRef.current?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [intervalMs, run]);

  return { data, error, loading, fetchedAt, refresh: run };
}
