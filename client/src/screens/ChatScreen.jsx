// ChatScreen.jsx: chat UI wired to the store and socket transport.
import { useState, useEffect, useRef } from 'react';
import {
  clearConversationForCurrentDevice,
  getState,
  messagesForConversation,
  selectConversation,
  sendMessage as sendStoreMessage,
  subscribe,
  sync,
} from '../state/store.jsx';
import { createUuid } from '../api/uuid.js';
import { encodeImageFile, IMAGE_MIME_TYPES } from '../api/attachment.js';

const EMOJIS = ['😀', '😂', '😊', '😍', '🥹', '😎', '😭', '😅', '❤️', '👍', '🙏', '🎉', '🔥', '✨', '🤔', '🙌'];

export default function ChatScreen() {
  const [state, setLocalState] = useState(getState());
  const [input, setInput] = useState('');
  const [error, setError] = useState(null);
  const [composerToolsOpen, setComposerToolsOpen] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [attachment, setAttachment] = useState(null);
  const messagesEnd = useRef(null);
  const inputRef = useRef(null);
  const fileInputRef = useRef(null);

  useEffect(() => {
    const unsubscribe = subscribe(setLocalState);
    return unsubscribe;
  }, []);

  useEffect(() => {
    messagesEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [state.messages]);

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

  async function handleSync() {
    setError(null);
    try {
      await sync(state.lastSeq);
    } catch (err) {
      setError(err.message || 'Sync failed');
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
        <div className="chat-actions">
          <button className="secondary" type="button" onClick={handleSync}>Sync</button>
          <details className="chat-options">
            <summary aria-label="Chat options">Options</summary>
            <button type="button" className="chat-clear" onClick={handleClearChat}>
              Clear chat on this device
            </button>
          </details>
        </div>
      </div>

      {error && <div className="error">{error}</div>}

      <div className="messages">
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
