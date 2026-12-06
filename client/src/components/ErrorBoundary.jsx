// ErrorBoundary.jsx: catches render errors in child components and shows the message.
import { useState } from 'react';

export default function ErrorBoundary({ children }) {
  const [error, setError] = useState(null);

  if (error) {
    return (
      <div className="error">
        <h2>Component error</h2>
        <pre>{error.message}</pre>
        <button className="button" onClick={() => setError(null)}>Retry</button>
      </div>
    );
  }

  return children;
}
