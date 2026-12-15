import React from 'react';
import { act, render, screen } from '@testing-library/react';

jest.mock('./AuthContext', () => ({
  useAuth: () => ({ user: { uid: 'owner-1', getIdToken: jest.fn() } })
}));
jest.mock('../services/firebase', () => ({ firebaseConfigured: true }));
jest.mock('../services/backendApi', () => ({
  createModule: jest.fn(),
  getDeviceStatusConfig: () => Promise.resolve({ offlineTimeoutMs: 360_000 }),
  updateModule: jest.fn()
}));
jest.mock('../services/firestoreService', () => ({
  createLocation: jest.fn(),
  updateLocation: jest.fn(),
  subscribeUserLocations: (_uid, onNext) => { onNext([]); return jest.fn(); },
  subscribeUserModules: (_uid, onNext) => {
    onNext([{
      id: 'module-1',
      name: 'Test module',
      status: 'online',
      lastSeenAt: new Date('2025-01-01T00:00:00.000Z'),
      disabled: false
    }]);
    return jest.fn();
  }
}));

import { DataProvider, useData } from './DataContext';

function ModuleStatus() {
  const { modules } = useData();
  return <span>{modules[0]?.status || 'Loading'}</span>;
}

afterEach(() => {
  jest.useRealTimers();
});

test('a module stays online through 360 seconds and changes to offline after it', async () => {
  jest.useFakeTimers().setSystemTime(new Date('2025-01-01T00:00:00.000Z'));
  render(<DataProvider><ModuleStatus /></DataProvider>);
  expect(screen.getByText('online')).toBeInTheDocument();

  await act(async () => {
    await Promise.resolve();
  });
  act(() => {
    jest.advanceTimersByTime(360_000);
  });
  expect(screen.getByText('online')).toBeInTheDocument();
  act(() => {
    jest.advanceTimersByTime(1);
  });
  expect(screen.getByText('offline')).toBeInTheDocument();
});
