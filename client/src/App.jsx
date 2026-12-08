// App.jsx: root component with screen navigation.
import { useState, useEffect, useRef } from 'react';
import { getState, subscribe } from './state/store.jsx';
import { useAuth } from './state/AuthContext.jsx';
import AuthScreen from './screens/AuthScreen.jsx';
import ListScreen from './screens/ListScreen.jsx';
import ChatScreen from './screens/ChatScreen.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';

export default function App() {
  const [state, setLocalState] = useState(getState());
  const messagesEnd = useRef(null);
  const { logout } = useAuth();

  useEffect(() => {
    const unsubscribe = subscribe(setLocalState);
    return unsubscribe;
  }, []);

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [state.messages]);

  const screen = state.user ? (state.selectedConversation ? 'chat' : 'list') : 'auth';

  return (
    <main className="container">
      <h1>ZoroChat</h1>
      {state.user && (
        <div className="navbar">
          <span>{state.user.username}</span>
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
      <div ref={messagesEnd} />
    </main>
  );
}
