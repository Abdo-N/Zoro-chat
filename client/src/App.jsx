// App.jsx: root component with screen navigation.
import { useState, useEffect } from 'react';
import { getState, subscribe } from './state/store.jsx';
import { useAuth } from './state/AuthContext.jsx';
import AuthScreen from './screens/AuthScreen.jsx';
import ListScreen from './screens/ListScreen.jsx';
import ChatScreen from './screens/ChatScreen.jsx';
import MetricsScreen from './screens/MetricsScreen.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';

export default function App() {
  const [state, setLocalState] = useState(getState());
  const [showMetrics, setShowMetrics] = useState(false);
  const { logout } = useAuth();

  useEffect(() => {
    const unsubscribe = subscribe(setLocalState);
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!state.user) setShowMetrics(false);
  }, [state.user]);

  const screen = state.user
    ? (showMetrics ? 'metrics' : state.selectedConversation ? 'chat' : 'list')
    : 'auth';

  if (screen === 'metrics') {
    return <MetricsScreen onBack={() => setShowMetrics(false)} />;
  }

  return (
    <main className="container">
      <h1>ZoroChat</h1>
      {state.user && (
        <div className="navbar">
          <span>{state.user.username}</span>
          <button className="button" onClick={() => setShowMetrics(true)}>Server metrics</button>
          <button className="button" onClick={logout}>Logout</button>
        </div>
      )}
      {state.user && screen !== 'chat' && (
        <p className={`connection-status ${state.status}`} role="status" aria-live="polite">
          Connection: <strong>{state.status}</strong>
        </p>
      )}
      {screen === 'auth' && <AuthScreen />}
      {screen === 'list' && (
        <ErrorBoundary>
          <ListScreen />
        </ErrorBoundary>
      )}
      {screen === 'chat' && (
        <ErrorBoundary>
          <ChatScreen />
        </ErrorBoundary>
      )}
    </main>
  );
}
