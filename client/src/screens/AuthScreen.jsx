// AuthScreen.jsx: login and registration form.
import { useState } from 'react';
import { useAuth } from '../state/AuthContext.jsx';

export default function AuthScreen() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [isRegistering, setIsRegistering] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const { login, register } = useAuth();

  async function handleSubmit(event) {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    try {
      const authenticate = isRegistering ? register : login;
      await authenticate(username.trim(), password);
    } catch (err) {
      setError(err.message || 'Login failed');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="auth-screen">
      <h2>{isRegistering ? 'Create account' : 'Sign in'}</h2>
      {error && <div className="error" role="alert">{error}</div>}
      <form onSubmit={handleSubmit} className="auth-form">
        <label>
          Username
          <input
            required
            minLength={3}
            maxLength={20}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder="e.g. alice"
            autoComplete="username"
          />
        </label>
        <label>
          Password
          <input
            required
            minLength={6}
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={isRegistering ? 'new-password' : 'current-password'}
          />
        </label>
        <button className="button" type="submit" disabled={isSubmitting}>
          {isSubmitting ? 'Please wait...' : isRegistering ? 'Register' : 'Sign in'}
        </button>
      </form>
      <p>
        {isRegistering ? 'Already have an account?' : 'New here?'}{' '}
        <button
          className="secondary"
          type="button"
          disabled={isSubmitting}
          onClick={() => {
            setIsRegistering((current) => !current);
            setError(null);
          }}
        >
          {isRegistering ? 'Sign in' : 'Create an account'}
        </button>
      </p>
    </div>
  );
}
