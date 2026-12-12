import { fireEvent, render, screen } from '@testing-library/react';
import { Modules } from './App';
import { useData } from './context/DataContext';
import { useAuth } from './context/AuthContext';
import { provisionDevice } from './services/backendApi';

jest.mock('./context/DataContext', () => ({
  useData: jest.fn()
}));
jest.mock('./context/AuthContext', () => ({
  useAuth: jest.fn()
}));
jest.mock('./services/backendApi', () => ({
  getModuleReadings: jest.fn(),
  provisionDevice: jest.fn()
}));

test('Firebase module management exposes provisioning and displays the returned secret once', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('firebase-id-token') };
  useAuth.mockReturnValue({ user });
  useData.mockReturnValue({
    modules: [{
      id: 'module-doc-id',
      name: 'SmartAir Module 001',
      deviceId: 'SMARTAIR-001',
      locationId: 'location-1',
      hardwareVersion: 'ESP8266 NodeMCU ESP-12E',
      sensors: ['DHT22', 'MQ-7', 'MQ-9'],
      status: 'never',
      lastSeen: 'Never'
    }],
    locations: [{ id: 'location-1', name: 'Kundan Nagar' }],
    mode: 'firebase',
    loading: false,
    saveModule: jest.fn(),
    archiveModule: jest.fn()
  });
  provisionDevice.mockResolvedValue({
    success: true,
    deviceSecret: 'one-time-module-secret',
    warning: 'Save this secret now. It is shown only once and cannot be retrieved later.'
  });

  render(<Modules />);
  fireEvent.click(screen.getByRole('button', { name: 'Provision device SMARTAIR-001' }));

  expect(await screen.findByText('one-time-module-secret')).toBeInTheDocument();
  expect(provisionDevice).toHaveBeenCalledWith('SMARTAIR-001', user);
});
