import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DeviceProvisioning from './DeviceProvisioning';
import { provisionDevice } from '../services/backendApi';

jest.mock('../services/backendApi', () => ({
  provisionDevice: jest.fn()
}));

beforeEach(() => {
  localStorage.clear();
  provisionDevice.mockReset();
});

test('provisions a module and shows its secret only in the one-time panel', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  provisionDevice.mockResolvedValue({
    success: true,
    deviceSecret: 'one-time-device-secret',
    warning: 'Save this secret now. It is shown only once and cannot be retrieved later.'
  });

  render(<DeviceProvisioning deviceId="SMARTAIR-001" user={user} />);
  fireEvent.click(screen.getByRole('button', { name: 'Provision device SMARTAIR-001' }));

  await waitFor(() => expect(screen.getByText('one-time-device-secret')).toBeInTheDocument());
  expect(provisionDevice).toHaveBeenCalledWith('SMARTAIR-001', user);
  expect(screen.getByText(/shown only once|cannot be retrieved later/i)).toBeInTheDocument();
  expect(localStorage.getItem('smartair_device_secret')).toBeNull();
  expect(screen.getByRole('button', { name: 'Provision device SMARTAIR-001' })).toBeDisabled();
});

test('copies the secret and removes it from the UI when closed', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  const writeText = jest.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText }
  });
  provisionDevice.mockResolvedValue({
    success: true,
    deviceSecret: 'copyable-one-time-secret',
    warning: 'Save this secret now. It is shown only once and cannot be retrieved later.'
  });

  render(<DeviceProvisioning deviceId="SMARTAIR-001" user={user} />);
  fireEvent.click(screen.getByRole('button', { name: 'Provision device SMARTAIR-001' }));
  await screen.findByText('copyable-one-time-secret');

  fireEvent.click(screen.getByRole('button', { name: 'Copy secret' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('copyable-one-time-secret'));
  expect(await screen.findByRole('status')).toHaveTextContent('Device secret copied.');

  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText('copyable-one-time-secret')).not.toBeInTheDocument();
});

test('shows provisioning failures without exposing a secret', async () => {
  const user = { getIdToken: jest.fn().mockResolvedValue('test-id-token') };
  provisionDevice.mockRejectedValue(new Error('Module not found.'));

  render(<DeviceProvisioning deviceId="SMARTAIR-001" user={user} />);
  fireEvent.click(screen.getByRole('button', { name: 'Provision device SMARTAIR-001' }));

  expect(await screen.findByRole('alert')).toHaveTextContent('Module not found.');
  expect(screen.queryByRole('region', { name: 'One-time device secret' })).not.toBeInTheDocument();
});
