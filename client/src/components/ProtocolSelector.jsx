import { useId, useState } from 'react';
import {
  saveProtocolPreference,
  SUPPORTED_PROTOCOLS,
} from '../api/protocolPreference.js';

const protocolLabels = {
  socket: 'Socket.IO',
  rest: 'REST polling',
};

export default function ProtocolSelector({ value, onChange }) {
  const id = useId();
  const [storageError, setStorageError] = useState('');

  if (!SUPPORTED_PROTOCOLS.includes(value)) {
    throw new RangeError(`Unsupported transport protocol: ${value}`);
  }
  if (typeof onChange !== 'function') {
    throw new TypeError('onChange must be a function');
  }

  function handleChange(event) {
    const nextProtocol = event.target.value;
    if (!SUPPORTED_PROTOCOLS.includes(nextProtocol)) {
      throw new RangeError(`Unsupported transport protocol: ${nextProtocol}`);
    }

    try {
      saveProtocolPreference(nextProtocol);
    } catch (error) {
      setStorageError(error.message);
      return;
    }

    setStorageError('');
    onChange(nextProtocol);
  }

  return (
    <div>
      <label htmlFor={id}>Messaging protocol</label>
      <select id={id} value={value} onChange={handleChange}>
        {SUPPORTED_PROTOCOLS.map((protocol) => (
          <option key={protocol} value={protocol}>
            {protocolLabels[protocol]}
          </option>
        ))}
      </select>
      {storageError && <small role="alert">{storageError}</small>}
    </div>
  );
}
