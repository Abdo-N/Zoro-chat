// ListScreen.jsx: user and group list. Select a conversation to open chat.
import { useEffect, useState } from 'react';
import { getState, subscribe, selectConversation } from '../state/store.jsx';

export default function ListScreen() {
  const [state, setLocalState] = useState(getState());

  const allUsers = [
    { id: 2, username: 'Bob' },
    { id: 3, username: 'Carol' },
  ];
  // Exclude the logged-in user from the direct-message list.
  const users = state.user ? allUsers.filter((u) => u.id !== state.user.id) : allUsers;
  const groups = [
    { id: 1, name: 'Team' },
  ];

  useEffect(() => {
    const unsubscribe = subscribe(setLocalState);
    return unsubscribe;
  }, []);

  return (
    <div className="list-screen">
      <h2>Conversations</h2>
      <section>
        <h3>Direct messages</h3>
        <ul>
          {users.map((user) => (
            <li key={user.id}>
              <button
                className="button"
                onClick={() => selectConversation({ type: 'user', id: user.id })}
              >
                {user.username}
              </button>
            </li>
          ))}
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
        </ul>
      </section>
    </div>
  );
}
