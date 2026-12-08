import { useEffect, useRef, useState } from 'react';
import {
  addMessage,
  clearConversationForCurrentDevice,
  createGroup,
  getState,
  listGroups,
  listUsers,
  messagesForConversation,
  onGroupCreated,
  selectConversation,
  subscribe,
} from '../state/store.jsx';
import { fetchConversationHistory } from '../api/history.js';
import { getLocalProfile } from '../state/localProfiles.js';
import { conversationKeyForTarget, readThroughFor } from '../state/conversation.js';

function messagePreview(message) {
  if (!message) return 'Start a conversation';
  if (message.deleted) return 'Message deleted';
  if (message.body) return message.body;
  if (message.attachment?.mimeType?.startsWith('audio/')) return 'Voice message';
  return message.attachment?.mimeType === 'image/gif' ? 'GIF' : 'Photo';
}

function formatTime(message) {
  if (!message) return '';
  const date = new Date(message.sent_at || message.created_at);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString() === new Date().toLocaleDateString()
    ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function Avatar({ src, label, size = 'normal', avatarRef }) {
  return (
    <span ref={avatarRef} className={`profile-avatar ${size}`} aria-hidden="true">
      {src
        ? <img src={src} alt="" />
        : <span>{label.trim().charAt(0).toUpperCase() || '?'}</span>}
    </span>
  );
}

export default function ListScreen({ onConversationSelect }) {
  const [state, setLocalState] = useState(getState());
  const [users, setUsers] = useState([]);
  const [groups, setGroups] = useState([]);
  const [groupName, setGroupName] = useState('');
  const [selectedMemberIds, setSelectedMemberIds] = useState([]);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const avatarNodes = useRef(new Map());

  useEffect(() => subscribe(setLocalState), []);

  useEffect(() => {
    let active = true;
    const unsubscribeGroupCreated = onGroupCreated((group) => {
      setGroups((current) => current.some((item) => item.id === group.id)
        ? current
        : [...current, group]);
    });

    Promise.all([listUsers(), listGroups()])
      .then(async ([availableUsers, userGroups]) => {
        if (!active) return;
        setUsers(availableUsers);
        setGroups((current) => {
          const merged = new Map(userGroups.map((group) => [group.id, group]));
          current.forEach((group) => {
            if (!merged.has(group.id)) merged.set(group.id, group);
          });
          return [...merged.values()];
        });

        const targets = [
          ...availableUsers.map((user) => ({ type: 'user', id: user.id })),
          ...userGroups.map((group) => ({ type: 'group', id: group.id })),
        ];
        await Promise.all(targets.map(async (target) => {
          try {
            const page = await fetchConversationHistory(target, undefined, 1);
            if (active) page.messages.forEach(addMessage);
          } catch (historyError) {
            if (historyError.status !== 404 && active) {
              console.warn('Could not load a conversation preview:', historyError.message);
            }
          }
        }));
      })
      .catch((err) => {
        if (active) setError(err.message || 'Could not load conversations');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
      unsubscribeGroupCreated();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const timer = setInterval(() => {
      listUsers()
        .then((latestUsers) => {
          if (active) setUsers(latestUsers);
        })
        .catch((err) => {
          if (active) console.warn('Could not refresh profile pictures:', err.message);
        });
    }, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  const direct = users.map((user) => ({
    type: 'user',
    id: user.id,
    source: user,
    title: getLocalProfile(state.user?.id, `user:${user.id}`).nickname || user.username,
  }));
  const groupItems = groups.map((group) => ({
    type: 'group',
    id: group.id,
    source: group,
    title: group.name,
  }));
  const filteredByType = filter === 'direct'
    ? direct
    : filter === 'groups'
      ? groupItems
      : [...direct, ...groupItems];
  const conversations = filteredByType
    .map((conversation) => {
      const lastMessage = messagesForConversation(conversation).at(-1) || null;
      const isSelected = state.selectedConversation?.type === conversation.type
        && state.selectedConversation.id === conversation.id;
      const readThrough = typeof window === 'undefined'
        ? 0
        : readThroughFor(
          window.localStorage,
          state.user?.id,
          conversationKeyForTarget(conversation),
        );
      const localProfile = conversation.type === 'user'
        ? getLocalProfile(state.user?.id, `user:${conversation.id}`)
        : {};

      return {
        ...conversation,
        key: `${conversation.type}:${conversation.id}`,
        isSelected,
        unread: Boolean(
          lastMessage
          && !isSelected
          && lastMessage.sender_id !== state.user?.id
          && lastMessage.seq > readThrough,
        ),
        profile: conversation.type === 'user'
          ? {
            ...localProfile,
            avatar: localProfile.avatar || conversation.source.avatar_url || '',
          }
          : {},
        lastMessage,
      };
    })
    .filter((conversation) => (
      `${conversation.title} ${conversation.source.username || ''}`
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    ))
    .sort((a, b) => {
      const seqDifference = (b.lastMessage?.seq || 0) - (a.lastMessage?.seq || 0);
      return seqDifference || a.title.localeCompare(b.title);
    });

  function toggleMember(memberId) {
    setSelectedMemberIds((selected) => selected.includes(memberId)
      ? selected.filter((id) => id !== memberId)
      : [...selected, memberId]);
  }

  async function handleCreateGroup(event) {
    event.preventDefault();
    setError('');
    setIsSubmitting(true);
    try {
      const group = await createGroup(groupName.trim(), selectedMemberIds);
      setGroups((current) => current.some((item) => item.id === group.id)
        ? current
        : [...current, group]);
      setGroupName('');
      setSelectedMemberIds([]);
    } catch (err) {
      setError(err.message || 'Could not create group');
    } finally {
      setIsSubmitting(false);
    }
  }

  function handleClearConversation(conversation) {
    if (!window.confirm('Clear this conversation from this device? Other people keep their messages.')) return;
    try {
      clearConversationForCurrentDevice(conversation);
      if (
        state.selectedConversation?.type === conversation.type
        && state.selectedConversation.id === conversation.id
      ) {
        selectConversation(null);
      }
    } catch (err) {
      setError(err.message || 'Could not clear this conversation');
    }
  }

  return (
    <aside className="conversation-sidebar" aria-label="Conversations">
      <div className="sidebar-heading">
        <div>
          <h1>Messages</h1>
        </div>
        <span className="conversation-total">{conversations.length}</span>
      </div>

      <label className="conversation-search">
        <span aria-hidden="true">⌕</span>
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search people and chats"
          aria-label="Search conversations"
        />
        {search && (
          <button type="button" className="search-clear" onClick={() => setSearch('')} aria-label="Clear search">
            ×
          </button>
        )}
      </label>

      <div className="conversation-filters" role="group" aria-label="Conversation type">
        {[
          ['all', 'All'],
          ['direct', 'People'],
          ['groups', 'Groups'],
        ].map(([value, label]) => (
          <button
            type="button"
            key={value}
            className={filter === value ? 'active' : ''}
            aria-pressed={filter === value}
            onClick={() => setFilter(value)}
          >
            {label}
          </button>
        ))}
      </div>

      {error && <p className="sidebar-error" role="alert">{error}</p>}
      {isLoading ? (
        <div className="conversation-loading"><span className="loading-dot" /> Loading conversations</div>
      ) : conversations.length === 0 ? (
        <div className="conversation-empty">
          <span aria-hidden="true">✦</span>
          <p>{search ? 'No matching conversations' : 'Your conversations will appear here'}</p>
        </div>
      ) : (
        <nav className="conversation-list" aria-label="Conversation list">
          {conversations.map((conversation) => (
            <div className="conversation-item-wrap" key={conversation.key}>
              <button
                type="button"
                className={`conversation-item ${conversation.isSelected ? 'selected' : ''} ${conversation.unread ? 'unread' : ''}`}
                onClick={(event) => {
                  const current = state.selectedConversation;
                  if (current && (current.type !== conversation.type || current.id !== conversation.id)) {
                    const source = avatarNodes.current.get(`${current.type}:${current.id}`);
                    const target = event.currentTarget.querySelector('.profile-avatar');
                    if (source && target) {
                      onConversationSelect?.(
                        source.getBoundingClientRect(),
                        target.getBoundingClientRect(),
                      );
                    }
                  }
                  selectConversation({ type: conversation.type, id: conversation.id });
                }}
              >
                <Avatar
                  avatarRef={(node) => {
                    if (node) avatarNodes.current.set(conversation.key, node);
                    else avatarNodes.current.delete(conversation.key);
                  }}
                  src={conversation.profile.avatar}
                  label={conversation.title}
                  size="large"
                />
                <span className="conversation-copy">
                  <span className="conversation-title-row">
                    <strong>{conversation.title}</strong>
                    <time>{formatTime(conversation.lastMessage)}</time>
                  </span>
                  <span className={`conversation-preview ${conversation.unread ? 'unread' : ''}`}>
                    {conversation.type === 'group' && conversation.lastMessage?.sender_name
                            ? `${getLocalProfile(
                              state.user?.id,
                              conversation.lastMessage.sender_id === state.user?.id
                                ? 'self'
                                : `user:${conversation.lastMessage.sender_id}`,
                            ).nickname || conversation.lastMessage.sender_name}: `
                      : ''}
                    {messagePreview(conversation.lastMessage)}
                  </span>
                </span>
                <span className="conversation-kind" aria-label={conversation.type === 'group' ? 'Group chat' : 'Direct message'}>
                  {conversation.type === 'group' ? '•••' : ''}
                </span>
              </button>
              <details className="conversation-menu">
                <summary
                  aria-label={`More options for ${conversation.title}`}
                  title="Conversation options"
                />
                <div className="conversation-menu-popover">
                  <button
                    type="button"
                    onClick={() => handleClearConversation(conversation)}
                  >
                    Clear on this device
                  </button>
                </div>
              </details>
            </div>
          ))}
        </nav>
      )}

      <details className="new-group">
        <summary><span>＋</span> Create a group</summary>
        <form onSubmit={handleCreateGroup}>
          <label htmlFor="group-name">Group name</label>
          <input
            id="group-name"
            value={groupName}
            onChange={(event) => setGroupName(event.target.value)}
            maxLength={100}
            required
            disabled={isLoading || isSubmitting}
          />
          <fieldset disabled={isLoading || isSubmitting || users.length === 0}>
            <legend>Choose members</legend>
            {users.map((user) => (
              <label className="group-member" key={user.id}>
                <input
                  type="checkbox"
                  checked={selectedMemberIds.includes(user.id)}
                  onChange={() => toggleMember(user.id)}
                />
                {getLocalProfile(state.user?.id, `user:${user.id}`).nickname || user.username}
              </label>
            ))}
          </fieldset>
          <button className="primary-button" type="submit" disabled={!groupName.trim() || !selectedMemberIds.length || isSubmitting}>
            {isSubmitting ? 'Creating…' : 'Create group'}
          </button>
        </form>
      </details>
      <div className="sidebar-footer">
        <span className={`status-pip ${state.status}`} />
        <span>{state.status === 'online' ? 'Connected' : state.status === 'reconnecting' ? 'Reconnecting…' : 'Offline'}</span>
      </div>
    </aside>
  );
}
