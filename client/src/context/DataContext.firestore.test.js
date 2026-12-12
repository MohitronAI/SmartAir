import { render, screen } from '@testing-library/react';

jest.mock('./AuthContext', () => ({ useAuth: () => ({ user: { uid: 'owner-1' } }) }));
jest.mock('../services/firebase', () => ({ firebaseConfigured: true }));
jest.mock('../services/backendApi', () => ({}));
jest.mock('../services/firestoreService', () => ({
  subscribeUserModules: (...args) => { args[1]([]); return () => {}; },
  subscribeUserLocations: (...args) => { args[1]([]); return () => {}; }
}));

import { DataProvider, useData } from './DataContext';

function CollectionState() {
  const { modules, locations, loading, error } = useData();
  return <div>
    <span>{loading ? 'Loading' : 'Ready'}</span>
    <span>{modules.length} modules</span>
    <span>{locations.length} locations</span>
    {error && <span role="alert">{error}</span>}
  </div>;
}

test('empty Firestore subscriptions produce empty collections without sample records', () => {
  render(<DataProvider><CollectionState /></DataProvider>);
  expect(screen.getByText('Ready')).toBeInTheDocument();
  expect(screen.getByText('0 modules')).toBeInTheDocument();
  expect(screen.getByText('0 locations')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
});
