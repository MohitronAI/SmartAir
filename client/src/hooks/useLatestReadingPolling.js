import { useCallback, useEffect, useRef } from 'react';

export const LATEST_READING_POLL_INTERVAL_MS = 60_000;

export function usePollingTask(
  refresh,
  resetKey,
  {
    enabled = true,
    intervalMs = 0,
    runOnMount = true,
    pauseWhenHidden = true
  } = {}
) {
  const refreshRef = useRef(refresh);
  const inFlightRef = useRef(null);
  const manualRunRef = useRef(() => {});
  const automaticRunRef = useRef(() => {});
  refreshRef.current = refresh;
  const refreshNow = useCallback(() => manualRunRef.current(), []);

  useEffect(() => {
    let active = true;
    let refreshing = false;
    let manualPending = false;
    let firstLoad = true;
    let controller = null;

    const run = async manual => {
      if (!active || (!manual && !enabled)) return;
      if (refreshing) {
        if (manual) manualPending = true;
        return;
      }
      if (!manual && pauseWhenHidden && document.visibilityState === 'hidden') return;
      refreshing = true;
      const requestController = new AbortController();
      controller = requestController;
      const refreshWhenReady = async () => {
        if (!active || requestController.signal.aborted) return;
        await refreshRef.current({
          signal: requestController.signal,
          isActive: () => active && !requestController.signal.aborted,
          firstLoad,
          manual
        });
      };
      const currentRun = inFlightRef.current
        ? inFlightRef.current.then(refreshWhenReady, error => {
          console.error('Previous polling request failed.', error);
          return refreshWhenReady();
        })
        : refreshWhenReady();
      inFlightRef.current = currentRun;
      try {
        await currentRun;
      } catch (error) {
        if (error?.name !== 'AbortError') console.error('Polling request failed.', error);
      } finally {
        firstLoad = false;
        refreshing = false;
        if (inFlightRef.current === currentRun) inFlightRef.current = null;
        if (controller === requestController) controller = null;
        if (manualPending && active) {
          manualPending = false;
          void run(true);
        }
      }
    };

    manualRunRef.current = () => run(true);
    automaticRunRef.current = () => run(false);
    const onVisibilityChange = () => {
      if (intervalMs > 0 && document.visibilityState !== 'hidden') void run(false);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    if (runOnMount) void run(false);

    return () => {
      active = false;
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (manualRunRef.current) manualRunRef.current = () => {};
      if (automaticRunRef.current) automaticRunRef.current = () => {};
    };
  }, [enabled, intervalMs, pauseWhenHidden, resetKey, runOnMount]);

  useEffect(() => {
    if (!enabled || !Number.isSafeInteger(intervalMs) || intervalMs <= 0) return undefined;
    const interval = window.setInterval(() => automaticRunRef.current(), intervalMs);
    return () => window.clearInterval(interval);
  }, [enabled, intervalMs, resetKey]);

  return refreshNow;
}

export function useLatestReadingPolling(
  refresh,
  resetKey,
  enabled = true,
  intervalMs = LATEST_READING_POLL_INTERVAL_MS
) {
  return usePollingTask(refresh, resetKey, { enabled, intervalMs });
}
