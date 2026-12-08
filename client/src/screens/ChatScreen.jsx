// ChatScreen.jsx: chat UI wired to the store and socket transport.
import { useState, useEffect, useRef } from 'react';
import { getState, subscribe, sendMessage as sendStoreMessage, selectConversation, sync, messagesForConversation } from '../state/store.jsx';
import { createUuid } from '../api/uuid.js';

export default function ChatScreen() {
  const [state, setLocalState] = useState(getState());
  const [input, setInput] = useState('');
  const [error, setError] = useState(null);
  const messagesEnd = useRef(null);

  useEffect(() => {
    const unsubscribe = subscribe(setLocalState);
    return unsubscribe;
  }, []);

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [state.messages]);

  async function handleSend(event) {
    event.preventDefault();
    if (!input.trim()) return;
    setError(null);

    try {
      const message = {
        uuid: createUuid(),
        recipient_id: state.selectedConversation?.type === 'user' ? state.selectedConversation.id : null,
        group_id: state.selectedConversation?.type === 'group' ? state.selectedConversation.id : null,
        body: input.trim(),
        sent_at: new Date().toISOString(),
      };
      await sendStoreMessage(message);
      setInput('');
    } catch (err) {
      setError(err.message || 'Send failed');
    }
  }

  async function handleSync() {
    setError(null);
    try {
      await sync(state.lastSeq);
    } catch (err) {
      setError(err.message || 'Sync failed');
    }
  }

  const messages = messagesForConversation(state.selectedConversation);

  return (
    <div className="chat-screen">
      <div className="chat-header">
        <h2>Chat</h2>
        <div className="status">
          <span className={`badge ${state.status}`}>{state.status}</span>
          {state.user && <span>{state.user.username}</span>}
        </div>
        <button className="button" onClick={handleSync}>Sync</button>
      </div>

      {error && <div className="error">{error}</div>}

      <div className="messages">
        {messages.map((message) => (
          <div key={message.uuid} className={`message ${message.sender_id === state.user?.id ? 'sent' : 'received'}`}>
            <div className="message-body">{message.body}</div>
            <div className="message-meta">
              {message.sender_name || 'You'} &bull; {new Date(message.sent_at).toLocaleTimeString()}
            </div>
          </div>
        ))}
        <div ref={messagesEnd} />
      </div>

      <form onSubmit={handleSend} className="send-form">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type a message..."
          disabled={!state.user || state.status !== 'online'}
        />
        <button className="button" type="submit" disabled={!input.trim() || !state.user || state.status !== 'online'}>
          Send
        </button>
      </form>
    </div>
  );
}
