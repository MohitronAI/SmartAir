import { act, renderHook, waitFor } from '@testing-library/react';
import {
  LATEST_READING_POLL_INTERVAL_MS,
  useLatestReadingPolling
} from './useLatestReadingPolling';

afterEach(() => {
  jest.useRealTimers();
});

test('latest readings poll every 60 seconds without overlapping refreshes', async () => {
  jest.useFakeTimers();
  const pending = [];
  const refresh = jest.fn(({ signal }) => new Promise(resolve => {
    pending.push({ resolve, signal });
  }));
  const view = renderHook(() => useLatestReadingPolling(refresh, 'module-1'));

  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(LATEST_READING_POLL_INTERVAL_MS).toBe(60_000);
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => {
    jest.advanceTimersByTime(60_000);
  });
  expect(refresh).toHaveBeenCalledTimes(1);

  await act(async () => {
    pending[0].resolve();
    await Promise.resolve();
  });
  await act(async () => { jest.advanceTimersByTime(LATEST_READING_POLL_INTERVAL_MS); });
  expect(refresh).toHaveBeenCalledTimes(2);

  view.unmount();
  expect(pending[1].signal.aborted).toBe(true);
});

test('manual refreshes queue behind an active request without overlapping it', async () => {
  const pending = [];
  const refresh = jest.fn(({ signal, manual }) => new Promise(resolve => {
    pending.push({ resolve, signal, manual });
  }));
  const view = renderHook(() => useLatestReadingPolling(refresh, 'module-manual'));
  const refreshNow = view.result.current;
  await act(async () => { await Promise.resolve(); });
  await act(async () => { refreshNow(); });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => { pending[0].resolve(); await Promise.resolve(); });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(refresh.mock.calls[1][0].manual).toBe(true);
  view.unmount();
  expect(pending[1].signal.aborted).toBe(true);
});

test('changing selection aborts stale requests before refreshing the new selection', async () => {
  const refresh = jest.fn(({ signal }) => new Promise(resolve => {
    signal.addEventListener('abort', resolve, { once: true });
  }));
  const view = renderHook(
    ({ moduleId }) => useLatestReadingPolling(refresh, moduleId),
    { initialProps: { moduleId: 'module-1' } }
  );
  const previousRequest = refresh.mock.calls[0][0];

  view.rerender({ moduleId: 'module-2' });
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));

  expect(previousRequest.signal.aborted).toBe(true);
  expect(previousRequest.isActive()).toBe(false);
  expect(refresh).toHaveBeenCalledTimes(2);
  view.unmount();
});
