// ListScreen.jsx: user and group list. Select a conversation to open chat.
import { useEffect, useState } from 'react';
import { getState, subscribe, selectConversation } from '../state/store.jsx';

export default function ListScreen() {
  const [state, setLocalState] = useState(getState());
  const [users, setUsers] = useState([]);
  const [groups, setGroups] = useState([]);
  const [error, setError] = useState(null);

  async function fetchUsers() {
    try {
      const response = await fetch('/api/auth/users');
      const payload = await response.json();
      setUsers(payload?.users || []);
    } catch (err) {
      setError(err.message || 'Failed to load users');
    }
  }

  async function fetchGroups() {
    try {
      const response = await fetch('/api/groups');
      const payload = await response.json();
      setGroups(payload?.groups || []);
    } catch (err) {
      setError(err.message || 'Failed to load groups');
    }
  }

  useEffect(() => {
    const unsubscribe = subscribe(setLocalState);
    if (state.user) {
      fetchUsers();
      fetchGroups();
    }
    return unsubscribe;
  }, [state.user]);

  const directUsers = users.filter((u) => u.id !== (state.user?.id ?? null));

  return (
    <div className="list-screen">
      <h2>Conversations</h2>
      {error && <div className="error">{error}</div>}
      <section>
        <h3>Direct messages</h3>
        <ul>
          {directUsers.map((user) => (
            <li key={user.id}>
              <button
                className="button"
                onClick={() => selectConversation({ type: 'user', id: user.id })}
              >
                {user.username}
              </button>
            </li>
          ))}
          {directUsers.length === 0 && !error && state.user && <p>No direct messages yet.</p>}
        </ul>
      </section>
      <section>
        <h3>Groups</h3>
        <ul>
          {groups.map((group) => (
            <li key={group.id}>
              <button
                className="button"
                onClick={() => selectConversation({ type: 'group', id: group.id })}
              >
                {group.name}
              </button>
            </li>
          ))}
          {groups.length === 0 && !error && state.user && <p>No groups yet.</p>}
        </ul>
      </section>
    </div>
  );
}
