// App.jsx: root component with screen navigation.
import { useState, useEffect, useRef } from 'react';
import { getState, subscribe, logout } from './state/store.jsx';
import AuthScreen from './screens/AuthScreen.jsx';
import ListScreen from './screens/ListScreen.jsx';
import ChatScreen from './screens/ChatScreen.jsx';

export default function App() {
  const [state, setLocalState] = useState(getState());
  const messagesEnd = useRef(null);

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
      <h1>Messaging App</h1>
      {state.user && (
        <div className="navbar">
          <span>{state.user.username}</span>
          <button className="button" onClick={logout}>Logout</button>
        </div>
      )}
      {screen === 'auth' && <AuthScreen />}
      {screen === 'list' && <ListScreen />}
      {screen === 'chat' && <ChatScreen />}
      <div ref={messagesEnd} />
    </main>
  );
}
