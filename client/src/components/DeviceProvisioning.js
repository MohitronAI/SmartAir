import React, { useState } from 'react';
import { provisionDevice } from '../services/backendApi';

export default function DeviceProvisioning({ deviceId, user }) {
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState('');
  const [warning, setWarning] = useState('');
  const [error, setError] = useState('');
  const [copyMessage, setCopyMessage] = useState('');

  const provision = async () => {
    setBusy(true);
    setSecret('');
    setWarning('');
    setError('');
    setCopyMessage('');
    try {
      const result = await provisionDevice(deviceId, user);
      setSecret(result.deviceSecret);
      setWarning(result.warning || 'Save this secret now. It cannot be retrieved later.');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  };

  const copySecret = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(secret);
      setCopyMessage('Device secret copied.');
    } catch {
      setCopyMessage('Copy is unavailable here. Select the secret and copy it manually.');
    }
  };

  const closeSecret = () => {
    setSecret('');
    setWarning('');
    setCopyMessage('');
  };

  return (
    <div className="device-provisioning">
      <button
        type="button"
        className="text-button"
        onClick={provision}
        disabled={busy || Boolean(secret)}
        aria-label={`Provision device ${deviceId}`}
      >
        {busy ? 'Provisioning…' : 'Provision device'}
      </button>
      {error && <span className="field-error" role="alert">{error}</span>}
      {secret && (
        <div className="device-secret-panel" role="region" aria-label="One-time device secret">
          <strong>Save this device secret now</strong>
          <p>{warning}</p>
          <code className="device-secret-value">{secret}</code>
          <div className="device-secret-actions">
            <button type="button" className="secondary-button" onClick={copySecret}>Copy secret</button>
            <button type="button" className="text-button" onClick={closeSecret}>Close</button>
          </div>
          {copyMessage && <span role="status">{copyMessage}</span>}
          <small>Do not store it in browser storage or commit it to source control. Provisioning again rotates the secret.</small>
        </div>
      )}
    </div>
  );
}
