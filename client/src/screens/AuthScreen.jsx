// AuthScreen.jsx: login screen. Calls the store login flow.
import { useState } from 'react';
import { login } from '../state/store.jsx';

export default function AuthScreen() {
  const [username, setUsername] = useState('');
  const [error, setError] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);
    if (!username.trim()) {
      setError('Enter a username');
      return;
    }
    try {
      await login(username.trim(), 'password');
    } catch (err) {
      setError(err.message || 'Login failed');
    }
  }

  return (
    <div className="auth-screen">
      <h2>Sign in</h2>
      {error && <div className="error">{error}</div>}
      <form onSubmit={handleSubmit} className="auth-form">
        <label>
          Username <br />
          <input
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="e.g. alice"
            autoFocus
          />
        </label>
        <button className="button" type="submit">Continue</button>
      </form>
    </div>
  );
}
