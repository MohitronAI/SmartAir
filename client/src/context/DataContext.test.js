import { render, screen } from '@testing-library/react';
jest.mock('../services/firebase', () => ({ firebaseConfigured: false, auth: null }));
import { normalizeModule } from './DataContext';
import { DataProvider, useData } from './DataContext';
import { AuthProvider } from './AuthContext';

function DataState() {
  const {modules,locations,loading,error}=useData();
  return <div>
    <span>{loading?'Loading':'Ready'}</span>
    <span>{modules.length} modules</span>
    <span>{locations.length} locations</span>
    {error&&<span role="alert">{error}</span>}
  </div>;
}

test('module data exposed to the UI excludes device credential material', () => {
  const module = normalizeModule({
    id: 'module-1',
    deviceId: 'SMARTAIR-001',
    deviceSecret: 'must-not-be-listed',
    deviceSecretHash: 'must-not-be-listed-either',
    status: 'never_connected',
    lastSeen: null
  });

  expect(module.deviceId).toBe('SMARTAIR-001');
  expect(module.status).toBe('never_connected');
  expect(module.lastSeen).toBe('Never connected');
  expect(module).not.toHaveProperty('deviceSecret');
  expect(module).not.toHaveProperty('deviceSecretHash');
});

test('module last-seen label uses the Firestore lastSeenAt timestamp', () => {
  const module=normalizeModule({
    id:'module-2',
    lastSeenAt:{toDate:()=>new Date('2025-01-01T00:00:00.000Z')}
  });
  expect(module.lastSeen).not.toBe('Never connected');
});

test('Firebase configuration failure leaves application collections empty without demo fallback', () => {
  render(<AuthProvider><DataProvider><DataState/></DataProvider></AuthProvider>);
  expect(screen.getByText('Ready')).toBeInTheDocument();
  expect(screen.getByText('0 modules')).toBeInTheDocument();
  expect(screen.getByText('0 locations')).toBeInTheDocument();
  expect(screen.getByRole('alert')).toHaveTextContent(/Firebase is not configured/i);
});
