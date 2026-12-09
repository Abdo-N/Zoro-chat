// ChatScreen.jsx: chat UI wired to the store and socket transport.
import { useState, useEffect, useRef } from 'react';
import {
  clearConversationForCurrentDevice,
  addMessage,
  deleteMessageForEveryone,
  getState,
  listGroups,
  listUsers,
  messagesForConversation,
  selectTransportProtocol,
  selectConversation,
  sendMessage as sendStoreMessage,
  subscribe,
} from '../state/store.jsx';
import { createUuid } from '../api/uuid.js';
import { encodeImageFile, IMAGE_MIME_TYPES } from '../api/attachment.js';
import { encodeAudioBlob } from '../api/audio.js';
import { downloadGiphyGif, searchGiphyGifs } from '../api/gifs.js';
import {
  closePoll,
  fetchReadReceipts,
  fetchPinnedMessages,
  markConversationRead,
  searchConversationMessages,
  setMessageReaction,
  setMessagePinned,
  voteOnPoll,
} from '../api/chatActions.js';
import { fetchConversationHistory } from '../api/history.js';
import { getLocalProfile } from '../state/localProfiles.js';
import { mascotReactionForMessage } from '../state/mascotReaction.js';
import ChatMascot from '../components/ChatMascot.jsx';

const EMOJIS = ['😀', '😂', '😊', '😍', '🥹', '😎', '😭', '😅', '❤️', '👍', '🙏', '🎉', '🔥', '✨', '🤔', '🙌'];
const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🎉'];

function messageSenderName(message, currentUserId) {
  const subject = message.sender_id === currentUserId ? 'self' : `user:${message.sender_id}`;
  return getLocalProfile(currentUserId, subject).nickname
    || message.sender_name
    || 'Unknown';
}

function messageTarget(conversation) {
  return {
    recipient_id: conversation?.type === 'user' ? conversation.id : null,
    group_id: conversation?.type === 'group' ? conversation.id : null,
  };
}

function PollCard({ message, userId, onVote, onClose }) {
  const { options, myVote, closed } = message.poll;
  const totalVotes = options.reduce((total, option) => total + option.votes, 0);

  return (
    <section className="poll-card" aria-label="Poll">
      <h3>{message.body}</h3>
      <div className="poll-options">
        {options.map((option) => {
          const selected = myVote === option.index;
          const share = totalVotes === 0 ? 0 : Math.round((option.votes / totalVotes) * 100);
          return (
            <button
              type="button"
              key={option.index}
              className={`poll-option ${selected ? 'selected' : ''}`}
              onClick={() => onVote(message, option.index)}
              disabled={closed}
            >
              <span className="poll-option-label">
                <span>{option.label}</span>
                <span>{option.votes} · {share}%</span>
              </span>
              <span className="poll-result-track">
                <span className="poll-result-fill" style={{ width: `${share}%` }} />
              </span>
            </button>
          );
        })}
      </div>
      <div className="poll-footer">
        <span>{totalVotes} vote{totalVotes === 1 ? '' : 's'} · {closed ? 'Closed' : 'Open'}</span>
        {message.sender_id === userId && !closed && (
          <button type="button" onClick={() => onClose(message)}>Close poll</button>
        )}
      </div>
    </section>
  );
}

export default function ChatScreen({ onEditProfile }) {
  const [state, setLocalState] = useState(getState());
  const messages = messagesForConversation(state.selectedConversation);
  const newestMessageSeq = messages.at(-1)?.seq ?? 0;
  const newestMessageUuid = messages.at(-1)?.uuid ?? null;
  const [input, setInput] = useState('');
  const [error, setError] = useState(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [searchJumpSeq, setSearchJumpSeq] = useState(null);
  const [readReceipts, setReadReceipts] = useState([]);
  const [mascotReaction, setMascotReaction] = useState({ id: 0, kind: 'idle' });
  const [composerToolsOpen, setComposerToolsOpen] = useState(false);
  const [emojiPickerOpen, setEmojiPickerOpen] = useState(false);
  const [gifPickerOpen, setGifPickerOpen] = useState(false);
  const [gifQuery, setGifQuery] = useState('');
  const [gifResults, setGifResults] = useState([]);
  const [gifLoading, setGifLoading] = useState(false);
  const [gifSelecting, setGifSelecting] = useState(false);
  const [gifError, setGifError] = useState('');
  const [attachment, setAttachment] = useState(null);
  const [pollComposerOpen, setPollComposerOpen] = useState(false);
  const [pollQuestion, setPollQuestion] = useState('');
  const [pollOptions, setPollOptions] = useState(['', '']);
  const [pinnedMessages, setPinnedMessages] = useState([]);
  const [isRecording, setIsRecording] = useState(false);
  const [contact, setContact] = useState(null);
  const [deletePendingSeq, setDeletePendingSeq] = useState(null);
  const messagesEnd = useRef(null);
  const messagesViewport = useRef(null);
  const previousScrollHeight = useRef(null);
  const inputRef = useRef(null);
  const fileInputRef = useRef(null);
  const historyBefore = useRef(null);
  const recorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const mountedRef = useRef(true);
  const messageNodes = useRef(new Map());
  const lastReadRequest = useRef('');
  const reactionCursor = useRef({ key: '', uuid: null, initialized: false });
  const reactionId = useRef(0);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(Boolean(state.selectedConversation));
  const [historyError, setHistoryError] = useState('');

  useEffect(() => {
    const unsubscribe = subscribe(setLocalState);
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (previousScrollHeight.current === null) return;
    const viewport = messagesViewport.current;
    if (viewport) {
      viewport.scrollTop += viewport.scrollHeight - previousScrollHeight.current;
    }
    previousScrollHeight.current = null;
  }, [state.messages]);

  useEffect(() => {
    if (previousScrollHeight.current !== null) return;
    messagesEnd.current?.scrollIntoView({ behavior: 'smooth' });
  }, [newestMessageUuid]);

  useEffect(() => {
    if (historyLoading || !state.selectedConversation) return undefined;
    const conversation = state.selectedConversation;
    const key = `${conversation.type}:${conversation.id}`;
    const latestMessage = messages.at(-1);
    const cursor = reactionCursor.current;

    if (cursor.key !== key || !cursor.initialized) {
      reactionCursor.current = { key, uuid: latestMessage?.uuid ?? null, initialized: true };
      return undefined;
    }
    if (!latestMessage || latestMessage.uuid === cursor.uuid) return undefined;

    reactionCursor.current = { key, uuid: latestMessage.uuid, initialized: true };
    reactionId.current += 1;
    setMascotReaction({
      id: reactionId.current,
      kind: mascotReactionForMessage(latestMessage, state.user?.id),
    });
    const timer = window.setTimeout(() => {
      setMascotReaction((current) => current.id === reactionId.current
        ? { ...current, kind: 'idle' }
        : current);
    }, 1150);
    return () => window.clearTimeout(timer);
  }, [
    historyLoading,
    newestMessageUuid,
    state.selectedConversation?.id,
    state.selectedConversation?.type,
    state.user?.id,
  ]);

  useEffect(() => {
    const conversation = state.selectedConversation;
    if (!conversation || !state.user || newestMessageSeq < 1) return;
    const key = `${conversation.type}:${conversation.id}:${newestMessageSeq}`;
    if (lastReadRequest.current === key) return;
    lastReadRequest.current = key;
    markConversationRead(conversation, newestMessageSeq).catch((err) => {
      if (lastReadRequest.current === key) {
        lastReadRequest.current = '';
        setError(err.message || 'Could not update read status');
      }
    });
  }, [
    newestMessageSeq,
    state.selectedConversation?.id,
    state.selectedConversation?.type,
    state.user?.id,
  ]);

  useEffect(() => {
    const conversation = state.selectedConversation;
    let active = true;
    let busy = false;
    setReadReceipts([]);
    if (!conversation) return undefined;

    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const receipts = await fetchReadReceipts(conversation);
        if (active) setReadReceipts(receipts);
      } catch (err) {
        if (active) setError(err.message || 'Could not load read receipts');
      } finally {
        busy = false;
      }
    };
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [state.selectedConversation?.id, state.selectedConversation?.type]);

  useEffect(() => {
    const query = searchQuery.trim();
    const conversation = state.selectedConversation;
    if (!searchOpen || !query || !conversation) {
      setSearchResults([]);
      setSearchLoading(false);
      setSearchError('');
      return undefined;
    }

    let active = true;
    setSearchLoading(true);
    setSearchError('');
    const timer = setTimeout(() => {
      searchConversationMessages(query, conversation)
        .then((results) => {
          if (active) setSearchResults(results);
        })
        .catch((err) => {
          if (active) {
            setSearchResults([]);
            setSearchError(err.message || 'Could not search this chat');
          }
        })
        .finally(() => {
          if (active) setSearchLoading(false);
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [
    searchOpen,
    searchQuery,
    state.selectedConversation?.id,
    state.selectedConversation?.type,
  ]);

  useEffect(() => {
    if (searchJumpSeq === null) return;
    const node = messageNodes.current.get(searchJumpSeq);
    if (!node) return;
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
    node.classList.add('message-highlight');
    window.setTimeout(() => node.classList.remove('message-highlight'), 2200);
    setSearchJumpSeq(null);
  }, [searchJumpSeq, state.messages]);

  useEffect(() => {
    const query = gifQuery.trim();
    if (!gifPickerOpen || !query) {
      setGifResults([]);
      setGifLoading(false);
      setGifError('');
      return undefined;
    }

    let active = true;
    setGifLoading(true);
    setGifError('');
    const timer = setTimeout(() => {
      searchGiphyGifs(query)
        .then((results) => {
          if (active) setGifResults(results);
        })
        .catch((err) => {
          if (active) {
            setGifResults([]);
            setGifError(err.message || 'Could not search GIPHY GIFs');
          }
        })
        .finally(() => {
          if (active) setGifLoading(false);
        });
    }, 300);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [gifPickerOpen, gifQuery]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    };
  }, []);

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

  useEffect(() => {
    const conversation = state.selectedConversation;
    let active = true;
    let busy = false;
    setPinnedMessages([]);
    if (!conversation) return undefined;

    const refreshPins = async () => {
      if (busy) return;
      busy = true;
      try {
        const pins = await fetchPinnedMessages(conversation);
        if (active) {
          pins.forEach(addMessage);
          setPinnedMessages(pins);
        }
      } catch (err) {
        if (active) setHistoryError(err.message || 'Could not load pinned messages');
      } finally {
        busy = false;
      }
    };
    refreshPins();
    const timer = setInterval(refreshPins, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [state.selectedConversation?.type, state.selectedConversation?.id]);

  useEffect(() => {
    let active = true;
    const conversation = state.selectedConversation;
    setContact(null);
    if (!conversation) return undefined;

    const request = conversation.type === 'user' ? listUsers() : listGroups();
    request
      .then((items) => {
        if (active) setContact(items.find((item) => item.id === conversation.id) || null);
      })
      .catch((err) => {
        if (active) setError(err.message || 'Could not load conversation details');
      });
    return () => {
      active = false;
    };
  }, [state.selectedConversation?.type, state.selectedConversation?.id]);

  useEffect(() => {
    const conversation = state.selectedConversation;
    if (state.protocol !== 'REST' || !conversation) return undefined;
    let active = true;
    let busy = false;
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const page = await fetchConversationHistory(conversation);
        if (active) page.messages.forEach(addMessage);
      } catch (err) {
        if (active) setHistoryError(err.message || 'Could not refresh chat');
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(refresh, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [state.protocol, state.selectedConversation?.type, state.selectedConversation?.id]);

  async function handleSend(event) {
    event.preventDefault();
    if (!input.trim() && !attachment) return;
    setError(null);

    try {
      const message = {
        uuid: createUuid(),
        ...messageTarget(state.selectedConversation),
        body: input.trim(),
        sent_at: new Date().toISOString(),
        attachment,
      };
      await sendStoreMessage(message);
      setInput('');
      setAttachment(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setComposerToolsOpen(false);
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

  async function handleCopyMessage(message) {
    if (!message.body) {
      setError('There is no text in this message to copy');
      return;
    }
    try {
      await navigator.clipboard.writeText(message.body);
      setError('');
    } catch (err) {
      setError(err.message || 'Clipboard access is unavailable in this browser');
    }
  }

  function closeMessageMenu(event) {
    const menu = event.currentTarget.closest('details');
    if (menu) menu.open = false;
  }

  async function handleDeleteMessage(message) {
    if (
      message.sender_id !== state.user?.id
      || message.deleted
      || deletePendingSeq !== null
    ) return;
    if (!window.confirm('Delete this message for everyone in the conversation?')) return;

    setDeletePendingSeq(message.seq);
    setError(null);
    try {
      await deleteMessageForEveryone(message.seq);
    } catch (err) {
      setError(err.message || 'Could not delete this message');
    } finally {
      setDeletePendingSeq(null);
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

  async function handleSelectGif(gif) {
    setGifSelecting(true);
    setError(null);
    try {
      setAttachment(await downloadGiphyGif(gif));
      setGifPickerOpen(false);
      setComposerToolsOpen(false);
    } catch (err) {
      setError(err.message || 'Could not load the selected GIPHY GIF');
    } finally {
      setGifSelecting(false);
    }
  }

  async function handleStartRecording() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Voice recording is not supported by this browser');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      audioChunksRef.current = [];
      const supportedTypes = [
        'audio/webm;codecs=opus',
        'audio/ogg;codecs=opus',
        'audio/mp4',
      ];
      const mimeType = supportedTypes.find((type) => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size) audioChunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        stream.getTracks().forEach((track) => track.stop());
        if (mountedRef.current) {
          setIsRecording(false);
          setError('The voice recording could not be completed');
        }
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        if (!mountedRef.current) return;
        setIsRecording(false);
        try {
          const blob = new Blob(audioChunksRef.current, {
            type: recorder.mimeType || mimeType || '',
          });
          setAttachment(await encodeAudioBlob(blob));
          setComposerToolsOpen(false);
        } catch (err) {
          setError(err.message || 'Could not prepare the voice message');
        }
      };
      recorder.start();
      setError(null);
      setComposerToolsOpen(false);
      setIsRecording(true);
    } catch (err) {
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
      setError(err.message || 'Microphone access was denied');
    }
  }

  function handleStopRecording() {
    if (recorderRef.current?.state === 'recording') recorderRef.current.stop();
  }

  async function handleCreatePoll(event) {
    event.preventDefault();
    const options = pollOptions.map((option) => option.trim()).filter(Boolean);
    if (options.length < 2) {
      setError('Add at least two poll options');
      return;
    }
    try {
      const message = await sendStoreMessage({
        uuid: createUuid(),
        ...messageTarget(state.selectedConversation),
        body: pollQuestion.trim(),
        sent_at: new Date().toISOString(),
        poll: { options },
      });
      addMessage(message);
      setPollQuestion('');
      setPollOptions(['', '']);
      setPollComposerOpen(false);
      setComposerToolsOpen(false);
      setError(null);
    } catch (err) {
      setError(err.message || 'Could not create the poll');
    }
  }

  async function handlePollVote(message, optionIndex) {
    try {
      addMessage(await voteOnPoll(message.seq, optionIndex));
    } catch (err) {
      setError(err.message || 'Could not record your vote');
    }
  }

  async function handleClosePoll(message) {
    try {
      addMessage(await closePoll(message.seq));
    } catch (err) {
      setError(err.message || 'Could not close the poll');
    }
  }

  async function handlePinMessage(message) {
    try {
      addMessage(await setMessagePinned(message.seq, !message.pinned));
    } catch (err) {
      setError(err.message || 'Could not update the pinned message');
    }
  }

  async function handleToggleReaction(message, emoji) {
    const active = !message.reactions?.some((reaction) => (
      reaction.emoji === emoji && reaction.reacted
    ));
    try {
      addMessage(await setMessageReaction(message.seq, emoji, active));
    } catch (err) {
      setError(err.message || 'Could not update the reaction');
    }
  }

  function handleJumpToSearchResult(message) {
    addMessage(message);
    setSearchOpen(false);
    setSearchJumpSeq(message.seq);
  }

  async function jumpToPinned(message) {
    const node = messageNodes.current.get(message.seq);
    if (node) {
      node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const conversation = state.selectedConversation;
    let before = historyBefore.current;
    if (!conversation || before === null || historyLoading) {
      setHistoryError('Could not locate this pinned message in the current history.');
      return;
    }

    setHistoryLoading(true);
    setHistoryError('');
    try {
      while (before !== null) {
        const page = await fetchConversationHistory(conversation, before);
        page.messages.forEach(addMessage);
        before = page.messages.at(-1)?.seq ?? null;
        historyBefore.current = before;
        setHistoryHasMore(page.hasMore);
        if (page.messages.some((item) => item.seq === message.seq)) {
          requestAnimationFrame(() => {
            messageNodes.current.get(message.seq)?.scrollIntoView({
              behavior: 'smooth',
              block: 'center',
            });
          });
          return;
        }
        if (!page.hasMore || page.messages.length === 0) break;
      }
      setHistoryError('That pinned message is no longer in this conversation.');
    } catch (err) {
      setHistoryError(err.message || 'Could not load the pinned message');
    } finally {
      setHistoryLoading(false);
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

  const peerProfile = state.selectedConversation?.type === 'user'
    ? getLocalProfile(state.user?.id, `user:${state.selectedConversation.id}`)
    : {};
  const conversationTitle = peerProfile.nickname
    || contact?.name
    || contact?.username
    || (state.selectedConversation?.type === 'group' ? 'Group conversation' : 'Conversation');
  const latestOwnMessage = [...messages].reverse().find((message) => (
    message.sender_id === state.user?.id && Number.isSafeInteger(message.seq) && !message.deleted
  ));
  const seenByCount = latestOwnMessage
    ? readReceipts.filter((receipt) => receipt.lastReadSeq >= latestOwnMessage.seq).length
    : 0;
  const seenLabel = seenByCount > 0
    ? state.selectedConversation?.type === 'group'
      ? `Seen by ${seenByCount}`
      : 'Seen'
    : 'Sent';

  return (
    <div className="chat-screen">
      <div
        key={mascotReaction.id}
        className={`chat-mascot-buddy ${mascotReaction.kind === 'idle' ? 'idle' : `reaction-${mascotReaction.kind}`}`}
        aria-hidden="true"
      >
        <ChatMascot className="chat-mascot-art" />
      </div>
      <div className="chat-header">
        <button
          className="chat-back"
          type="button"
          onClick={() => selectConversation(null)}
          aria-label="Back to conversations"
        >
          <span aria-hidden="true">←</span>
        </button>
        <div className="chat-contact-heading">
          <span className="profile-avatar">
            {peerProfile.avatar || contact?.avatar_url
              ? <img src={peerProfile.avatar || contact.avatar_url} alt="" />
              : <span>{conversationTitle.charAt(0).toUpperCase() || '?'}</span>}
          </span>
          <div className="chat-contact-copy">
            <h2>{conversationTitle}</h2>
            <span>{state.selectedConversation?.type === 'group' ? 'Group conversation' : 'Direct message'}</span>
          </div>
        </div>
        <div className="status">
          <span className={`badge ${state.status}`}>{state.status}</span>
        </div>
        <label className="transport-selector">
          <span>Transport</span>
          <select value={state.protocol} onChange={handleTransportChange}>
            <option value="socket.io">Socket.IO</option>
            <option value="REST">REST polling</option>
          </select>
        </label>
        <div className="chat-actions">
          <details
            className="chat-options"
            onMouseLeave={(event) => {
              const details = event.currentTarget;
              window.setTimeout(() => {
                if (!details.matches(':hover')) details.open = false;
              }, 120);
            }}
          >
            <summary aria-label="Chat options" title="Chat options">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </summary>
            <div className="chat-options-menu">
              <button type="button" className="chat-clear" onClick={(event) => {
                closeMessageMenu(event);
                handleClearChat();
              }}>
                Clear chat on this device
              </button>
              {state.selectedConversation?.type === 'user' && contact && (
                <button type="button" onClick={(event) => {
                  closeMessageMenu(event);
                  onEditProfile?.(contact);
                }}>
                  Edit nickname
                </button>
              )}
              <button type="button" onClick={(event) => {
                closeMessageMenu(event);
                setSearchOpen(true);
                setSearchQuery('');
                setSearchResults([]);
              }}>
                Search messages
              </button>
            </div>
          </details>
        </div>
      </div>

      {searchOpen && (
        <section className="chat-search-panel" aria-label="Search messages in this chat">
          <label>
            <span>Search messages</span>
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              maxLength={100}
              placeholder="Type to search this conversation"
              autoComplete="off"
            />
          </label>
          <button
            type="button"
            className="chat-search-close"
            onClick={() => setSearchOpen(false)}
            aria-label="Close message search"
          >
            ×
          </button>
          <div className="chat-search-results" aria-live="polite">
            {searchLoading && <span className="chat-search-message">Searching…</span>}
            {!searchLoading && searchError && (
              <span className="chat-search-message search-error">{searchError}</span>
            )}
            {!searchLoading && !searchError && searchQuery.trim() && searchResults.length === 0 && (
              <span className="chat-search-message">No matching messages</span>
            )}
            {searchResults.map((message) => (
              <button
                type="button"
                key={message.seq}
                className="chat-search-result"
                onClick={() => handleJumpToSearchResult(message)}
              >
                <span>{message.body}</span>
                <time dateTime={message.sent_at}>
                  {new Date(message.sent_at).toLocaleString()}
                </time>
              </button>
            ))}
          </div>
        </section>
      )}

      {error && <div className="error">{error}</div>}

      {historyError && <div className="error" role="alert">{historyError}</div>}
      {pinnedMessages.length > 0 && (
        <aside className="pinned-messages" aria-label="Pinned messages">
          <span className="pinned-heading">Pinned</span>
          {pinnedMessages.map((message) => (
            <button type="button" key={message.seq} onClick={() => jumpToPinned(message)}>
              {message.body || (message.poll
                ? 'Poll'
                : message.attachment?.mimeType?.startsWith('audio/')
                  ? 'Voice message'
                  : 'Photo')}
            </button>
          ))}
        </aside>
      )}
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
          <div
            key={message.uuid}
            className={`message ${message.sender_id === state.user?.id ? 'sent' : 'received'} ${message.deleted ? 'message-deleted' : ''} ${(message.reactions || []).length ? 'has-reactions' : ''}`}
            ref={(node) => {
              if (node) messageNodes.current.set(message.seq, node);
              else messageNodes.current.delete(message.seq);
            }}
          >
            {!message.deleted && (
              <details
                className="message-menu"
                onMouseLeave={(event) => {
                  const details = event.currentTarget;
                  window.setTimeout(() => {
                    if (!details.matches(':hover')) details.open = false;
                  }, 120);
                }}
              >
                <summary aria-label="Message options" title="Message options">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <div className="message-menu-popover">
                  <button
                    type="button"
                    onClick={(event) => {
                      closeMessageMenu(event);
                      handleCopyMessage(message);
                    }}
                    disabled={!message.body}
                  >
                    Copy text
                  </button>
                  <div className="message-menu-reactions" role="group" aria-label="Add reaction">
                    {REACTION_EMOJIS.map((emoji) => (
                      <button
                        type="button"
                        key={emoji}
                        onClick={(event) => {
                          closeMessageMenu(event);
                          handleToggleReaction(message, emoji);
                        }}
                        aria-label={`React with ${emoji}`}
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                  <button type="button" onClick={() => handlePinMessage(message)}>
                    {message.pinned ? 'Unpin message' : 'Pin message'}
                  </button>
                  {message.sender_id === state.user?.id && (
                    <button
                      type="button"
                      className="delete-action"
                      onClick={(event) => {
                        closeMessageMenu(event);
                        handleDeleteMessage(message);
                      }}
                      disabled={deletePendingSeq === message.seq}
                    >
                      {deletePendingSeq === message.seq ? 'Deleting…' : 'Delete for everyone'}
                    </button>
                  )}
                </div>
              </details>
            )}
            {message.deleted ? (
              <div className="deleted-message-copy">This message was deleted</div>
            ) : (
              <>
                {message.poll
                  ? (
                    <PollCard
                      message={message}
                      userId={state.user?.id}
                      onVote={handlePollVote}
                      onClose={handleClosePoll}
                    />
                  )
                  : message.body && <div className="message-body">{message.body}</div>}
                {message.attachment && (
                  message.attachment.mimeType.startsWith('audio/')
                    ? (
                      <audio
                        className="message-audio"
                        controls
                        preload="metadata"
                        src={`data:${message.attachment.mimeType};base64,${message.attachment.data}`}
                      >
                        Your browser does not support audio playback.
                      </audio>
                    )
                    : (
                      <img
                        className="message-attachment"
                        src={`data:${message.attachment.mimeType};base64,${message.attachment.data}`}
                        alt={message.attachment.fileName}
                        loading="lazy"
                      />
                    )
                )}
              </>
            )}
            {!message.deleted && Number.isSafeInteger(message.seq) && (message.reactions || []).length > 0 && (
              <div className="message-reaction-row" aria-label="Message reactions">
                {(message.reactions || []).map((reaction) => (
                    <button
                      type="button"
                      key={reaction.emoji}
                      className={`message-reaction ${reaction.reacted ? 'reacted' : ''}`}
                      onClick={() => handleToggleReaction(message, reaction.emoji)}
                      aria-label={`${reaction.emoji}, ${reaction.count} reaction${reaction.count === 1 ? '' : 's'}`}
                      aria-pressed={reaction.reacted}
                    >
                      <span>{reaction.emoji}</span>
                      <span>{reaction.count}</span>
                    </button>
                ))}
              </div>
            )}
            <div className="message-meta">
              <span>
                {messageSenderName(message, state.user?.id)} &bull; {new Date(message.sent_at).toLocaleTimeString()}
              </span>
              {latestOwnMessage?.seq === message.seq && (
                <span className="message-read-status">{seenLabel}</span>
              )}
            </div>
          </div>
        ))}
        <div ref={messagesEnd} />
      </div>

      {pollComposerOpen && (
        <form className="poll-composer" onSubmit={handleCreatePoll}>
          <label>
            Poll question
            <input
              value={pollQuestion}
              onChange={(event) => setPollQuestion(event.target.value)}
              maxLength={200}
              required
              placeholder="Ask a question"
            />
          </label>
          {pollOptions.map((option, index) => (
            <div className="poll-option-input" key={index}>
              <input
                value={option}
                onChange={(event) => setPollOptions((current) => current.map((item, itemIndex) => (
                  itemIndex === index ? event.target.value : item
                )))}
                maxLength={80}
                required
                aria-label={`Poll option ${index + 1}`}
                placeholder={`Option ${index + 1}`}
              />
              {pollOptions.length > 2 && (
                <button
                  type="button"
                  aria-label={`Remove option ${index + 1}`}
                  onClick={() => setPollOptions((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <div className="poll-composer-actions">
            {pollOptions.length < 6 && (
              <button type="button" onClick={() => setPollOptions((current) => [...current, ''])}>
                Add option
              </button>
            )}
            <button type="button" onClick={() => setPollComposerOpen(false)}>Cancel</button>
            <button type="submit" className="primary-button">Create poll</button>
          </div>
        </form>
      )}

      <form onSubmit={handleSend} className="send-form">
        <div className="composer-tools">
          <button
            className="composer-tools-toggle"
            type="button"
            aria-label="More message options"
            aria-expanded={composerToolsOpen || emojiPickerOpen || gifPickerOpen}
            onClick={() => {
              setEmojiPickerOpen(false);
              setGifPickerOpen(false);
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
                📎 <span>Photo or GIF</span>
              </button>
              <button
                type="button"
                className="composer-tool-option"
                disabled={!state.user || state.status !== 'online'}
                onClick={() => {
                  setComposerToolsOpen(false);
                  setEmojiPickerOpen(false);
                  setGifPickerOpen(true);
                  setGifQuery('');
                  setGifResults([]);
                }}
              >
                GIF <span>Search GIPHY</span>
              </button>
              <button
                type="button"
                className="composer-tool-option"
                onClick={isRecording ? handleStopRecording : handleStartRecording}
                disabled={!state.user || state.status !== 'online'}
              >
                {isRecording ? '■' : '🎙️'} <span>{isRecording ? 'Stop recording' : 'Voice message'}</span>
              </button>
              <button
                type="button"
                className="composer-tool-option"
                onClick={() => {
                  setComposerToolsOpen(false);
                  setPollComposerOpen((open) => !open);
                  setPollOptions(['', '']);
                }}
              >
                ◉ <span>Create poll</span>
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
          {gifPickerOpen && (
            <section className="gif-picker" aria-label="Search GIPHY GIFs">
              <label>
                Search GIFs
                <input
                  type="search"
                  value={gifQuery}
                  onChange={(event) => setGifQuery(event.target.value)}
                  maxLength={100}
                  placeholder="Search GIPHY"
                  autoComplete="off"
                />
              </label>
              <div className="gif-picker-results" aria-live="polite">
                {gifLoading && <span className="gif-picker-message">Searching…</span>}
                {!gifLoading && gifError && (
                  <span className="gif-picker-message">{gifError}</span>
                )}
                {!gifLoading && !gifError && gifQuery.trim() && gifResults.length === 0 && (
                  <span className="gif-picker-message">No GIFs found</span>
                )}
                {gifResults.map((gif) => (
                  <button
                    key={gif.id}
                    type="button"
                    className="gif-picker-result"
                    onClick={() => handleSelectGif(gif)}
                    disabled={gifSelecting}
                    aria-label={`Choose ${gif.title}`}
                  >
                    <img src={gif.previewUrl} alt="" loading="lazy" />
                  </button>
                ))}
              </div>
              <span className="gif-picker-attribution">GIFs powered by GIPHY</span>
            </section>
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
        <textarea
          ref={inputRef}
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            // Enter sends; Shift+Enter keeps the newline (multi-line bodies
            // must round-trip exactly, so this cannot be a single-line input).
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              handleSend(e);
            }
          }}
          placeholder="Type a message..."
          disabled={!state.user || state.status !== 'online'}
        />
        {isRecording ? (
          <button
            className="primary-button recording-stop"
            type="button"
            onClick={handleStopRecording}
            aria-label="Stop voice recording"
          >
            <span aria-hidden="true">●</span> Stop
          </button>
        ) : (
          <button
            className="primary-button send-button"
            type="submit"
            disabled={(!input.trim() && !attachment) || !state.user || state.status !== 'online'}
            aria-label="Send message"
            title="Send message"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M21.5 2.7 14.8 21c-.4 1.1-1.9 1.1-2.4.1l-3.1-6.2-6.2-3.1c-1-.5-1-2 .1-2.4l18.3-6.7Z" />
              <path d="m9.3 14.7 6.2-6.2" />
            </svg>
          </button>
        )}
      </form>
      {attachment && (
        <div className="attachment-preview">
          {attachment.mimeType.startsWith('audio/')
            ? (
              <audio
                controls
                src={`data:${attachment.mimeType};base64,${attachment.data}`}
                aria-label="Voice message preview"
              />
            )
            : (
              <img
                src={`data:${attachment.mimeType};base64,${attachment.data}`}
                alt={`Preview: ${attachment.fileName}`}
              />
            )}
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
