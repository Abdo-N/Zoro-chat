// ChatScreen.jsx: chat UI wired to the store and socket transport.
import { useState, useEffect, useRef } from 'react';
import {
  clearConversationForCurrentDevice,
  addMessage,
  getState,
  messagesForConversation,
  selectTransportProtocol,
  selectConversation,
  sendMessage as sendStoreMessage,
  subscribe,
} from '../state/store.jsx';
import { createUuid } from '../api/uuid.js';
import { encodeImageFile, IMAGE_MIME_TYPES } from '../api/attachment.js';
import { fetchConversationHistory } from '../api/history.js';

const EMOJIS = ['😀', '😂', '😊', '😍', '🥹', '😎', '😭', '😅', '❤️', '👍', '🙏', '🎉', '🔥', '✨', '🤔', '🙌'];

export default function ChatScreen() {
  const [state, setLocalState] = useState(getState());
  const [input, setInput] = useState('');
  const [error, setError] = useState(null);
  const [composerToolsOpen, setComposerToolsOpen] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [attachment, setAttachment] = useState(null);
  const messagesEnd = useRef(null);
  const messagesViewport = useRef(null);
  const previousScrollHeight = useRef(null);
  const inputRef = useRef(null);
  const fileInputRef = useRef(null);
  const historyBefore = useRef(null);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState('');

  useEffect(() => {
    const unsubscribe = subscribe(setLocalState);
    return unsubscribe;
  }, []);

  useEffect(() => {
    const viewport = messagesViewport.current;
    if (viewport && previousScrollHeight.current !== null) {
      viewport.scrollTop += viewport.scrollHeight - previousScrollHeight.current;
      previousScrollHeight.current = null;
      return;
    }
    messagesEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [state.messages]);

  useEffect(() => {
    let active = true;
    const conversation = state.selectedConversation;
    historyBefore.current = null;
    setHistoryHasMore(false);
    setHistoryLoading(Boolean(conversation));
    setHistoryError('');

    if (!conversation) return undefined;

    fetchConversationHistory(conversation)
      .then((page) => {
        if (!active) return;
        page.messages.forEach(addMessage);
        historyBefore.current = page.messages.at(-1)?.seq ?? null;
        setHistoryHasMore(page.hasMore);
      })
      .catch((err) => {
        if (active) setHistoryError(err.message || 'Could not load conversation history');
      })
      .finally(() => {
        if (active) setHistoryLoading(false);
      });

    return () => {
      active = false;
    };
  }, [state.selectedConversation?.type, state.selectedConversation?.id]);

  async function handleSend(event) {
    event.preventDefault();
    if (!input.trim() && !attachment) return;
    setError(null);

    try {
      const message = {
        uuid: createUuid(),
        recipient_id: state.selectedConversation?.type === 'user' ? state.selectedConversation.id : null,
        group_id: state.selectedConversation?.type === 'group' ? state.selectedConversation.id : null,
        body: input.trim(),
        sent_at: new Date().toISOString(),
        attachment,
      };
      await sendStoreMessage(message);
      setInput('');
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err) {
      setError(err.message || 'Send failed');
    }
  }

  async function handleLoadOlder() {
    const conversation = state.selectedConversation;
    const before = historyBefore.current;
    if (!conversation || before === null || historyLoading) return;

    setHistoryLoading(true);
    setHistoryError('');
    try {
      const page = await fetchConversationHistory(conversation, before);
      const current = getState().selectedConversation;
      if (current?.type !== conversation.type || current.id !== conversation.id) return;

      if (page.messages.length > 0) {
        previousScrollHeight.current = messagesViewport.current?.scrollHeight ?? null;
        page.messages.forEach(addMessage);
        historyBefore.current = page.messages.at(-1)?.seq ?? before;
      }
      setHistoryHasMore(page.hasMore);
    } catch (err) {
      const current = getState().selectedConversation;
      if (current?.type === conversation.type && current.id === conversation.id) {
        setHistoryError(err.message || 'Could not load older messages');
      }
    } finally {
      const current = getState().selectedConversation;
      if (current?.type === conversation.type && current.id === conversation.id) {
        setHistoryLoading(false);
      }
    }
  }

  async function handleTransportChange(event) {
    setError(null);
    try {
      await selectTransportProtocol(event.target.value);
    } catch (err) {
      setError(err.message || 'Could not change transport');
    }
  }

  async function handleAttachmentChange(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);

    try {
      const selectedAttachment = await encodeImageFile(file);
      setAttachment(selectedAttachment);
      setComposerToolsOpen(false);
    } catch (err) {
      setAttachment(null);
      event.target.value = '';
      setError(err.message || 'Could not load the image');
    }
  }

  function handleEmoji(emoji) {
    const inputElement = inputRef.current;
    const start = inputElement?.selectionStart ?? input.length;
    const end = inputElement?.selectionEnd ?? input.length;
    setInput(`${input.slice(0, start)}${emoji}${input.slice(end)}`);
    setEmojiPickerOpen(false);
    setComposerToolsOpen(false);
    requestAnimationFrame(() => {
      inputElement?.focus();
      inputElement?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }

  function handleClearChat() {
    if (!window.confirm('Clear this chat from this device? Other participants will keep their messages.')) {
      return;
    }

    try {
      clearConversationForCurrentDevice(state.selectedConversation);
      setError(null);
    } catch (err) {
      setError(err.message || 'Could not clear this chat on this device');
    }
  }

  const messages = messagesForConversation(state.selectedConversation);

  return (
    <div className="chat-screen">
      <div className="chat-header">
        <button
          className="chat-back"
          type="button"
          onClick={() => selectConversation(null)}
          aria-label="Back to conversations"
        >
          <span aria-hidden="true">←</span> Chats
        </button>
        <h2>Chat</h2>
        <div className="status">
          <span className={`badge ${state.status}`}>{state.status}</span>
          {state.user && <span>{state.user.username}</span>}
        </div>
        <label className="transport-selector">
          <span>Transport</span>
          <select value={state.protocol} onChange={handleTransportChange}>
            <option value="socket.io">Socket.IO</option>
            <option value="REST">REST polling</option>
          </select>
        </label>
        <div className="chat-actions">
          <details className="chat-options">
            <summary aria-label="Chat options">Options</summary>
            <button type="button" className="chat-clear" onClick={handleClearChat}>
              Clear chat on this device
            </button>
          </details>
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      {historyError && <div className="error" role="alert">{historyError}</div>}
      <div className="messages" ref={messagesViewport}>
        {historyHasMore && (
          <button
            className="secondary"
            type="button"
            onClick={handleLoadOlder}
            disabled={historyLoading}
          >
            {historyLoading ? 'Loading...' : 'Load earlier messages'}
          </button>
        )}
        {historyLoading && messages.length === 0 && <p>Loading message history...</p>}
        {messages.map((message) => (
          <div key={message.uuid} className={`message ${message.sender_id === state.user?.id ? 'sent' : 'received'}`}>
            {message.body && <div className="message-body">{message.body}</div>}
            {message.attachment && (
              <img
                className="message-attachment"
                src={`data:${message.attachment.mimeType};base64,${message.attachment.data}`}
                alt={message.attachment.fileName}
                loading="lazy"
              />
            )}
            <div className="message-meta">
              {message.sender_name || 'You'} &bull; {new Date(message.sent_at).toLocaleTimeString()}
            </div>
          </div>
        ))}
        <div ref={messagesEnd} />
      </div>

      <form onSubmit={handleSend} className="send-form">
        <div className="composer-tools">
          <button
            className="composer-tools-toggle"
            type="button"
            aria-label="More message options"
            aria-expanded={composerToolsOpen || emojiPickerOpen}
            onClick={() => {
              setEmojiPickerOpen(false);
              setComposerToolsOpen((open) => !open);
            }}
          >
            +
          </button>
          {composerToolsOpen && (
            <div className="composer-tools-menu" role="group" aria-label="Message options">
              <button
                type="button"
                className="composer-tool-option"
                onClick={() => {
                  setComposerToolsOpen(false);
                  setEmojiPickerOpen(true);
                }}
              >
                🙂 <span>Emoji</span>
              </button>
              <button
                type="button"
                className="composer-tool-option"
                disabled={!state.user || state.status !== 'online'}
                onClick={() => {
                  setComposerToolsOpen(false);
                  fileInputRef.current?.click();
                }}
              >
                📎 <span>Attach</span>
              </button>
            </div>
          )}
          {emojiPickerOpen && (
            <div className="emoji-picker" role="group" aria-label="Choose an emoji">
              {EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="emoji-choice"
                  aria-label={`Insert ${emoji}`}
                  onClick={() => handleEmoji(emoji)}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
          <input
            ref={fileInputRef}
            className="file-input-hidden"
            type="file"
            accept={[...IMAGE_MIME_TYPES].join(',')}
            onChange={handleAttachmentChange}
            tabIndex={-1}
            aria-label="Choose an image or GIF"
          />
        </div>
        <input
          ref={inputRef}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Type a message..."
          disabled={!state.user || state.status !== 'online'}
        />
        <button className="button" type="submit" disabled={(!input.trim() && !attachment) || !state.user || state.status !== 'online'}>
          Send
        </button>
      </form>
      {attachment && (
        <div className="attachment-preview">
          <img
            src={`data:${attachment.mimeType};base64,${attachment.data}`}
            alt={`Preview: ${attachment.fileName}`}
          />
          <span>{attachment.fileName}</span>
          <button type="button" className="secondary" onClick={() => {
            setAttachment(null);
            if (fileInputRef.current) fileInputRef.current.value = '';
          }}>
            Remove
          </button>
        </div>
      )}
    </div>
  );
}
