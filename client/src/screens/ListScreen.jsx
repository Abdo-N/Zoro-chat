// ListScreen.jsx: user and group list. Select a conversation to open chat.
import { useEffect, useState } from 'react';
import {
  createGroup,
  listGroups,
  listUsers,
  onGroupCreated,
  selectConversation,
} from '../state/store.jsx';

export default function ListScreen() {
  const [users, setUsers] = useState([]);
  const [groups, setGroups] = useState([]);
  const [groupName, setGroupName] = useState('');
  const [selectedMemberIds, setSelectedMemberIds] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(null);

  useEffect(() => {
    let active = true;
    const unsubscribeGroupCreated = onGroupCreated((group) => {
      setGroups((currentGroups) => (
        currentGroups.some((current) => current.id === group.id)
          ? currentGroups
          : [...currentGroups, group]
      ));
    });

    Promise.all([listUsers(), listGroups()])
      .then(([availableUsers, userGroups]) => {
        if (!active) return;
        setUsers(availableUsers);
        setGroups((currentGroups) => {
          const merged = new Map(userGroups.map((group) => [group.id, group]));
          for (const group of currentGroups) {
            if (!merged.has(group.id)) merged.set(group.id, group);
          }
          return [...merged.values()];
        });
      })
      .catch((err) => {
        if (active) setError(err.message || 'Could not load users and groups');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
      unsubscribeGroupCreated();
    };
  }, []);

  function toggleMember(memberId) {
    setSelectedMemberIds((selected) => (
      selected.includes(memberId)
        ? selected.filter((id) => id !== memberId)
        : [...selected, memberId]
    ));
  }

  async function handleCreateGroup(event) {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setIsSubmitting(true);

    try {
      const group = await createGroup(groupName.trim(), selectedMemberIds);
      setGroups((currentGroups) => (
        currentGroups.some((current) => current.id === group.id)
          ? currentGroups
          : [...currentGroups, group]
      ));
      setGroupName('');
      setSelectedMemberIds([]);
      setSuccess(`"${group.name}" was created successfully.`);
    } catch (err) {
      setError(err.message || 'Could not create group');
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="list-screen">
      <h2>Conversations</h2>
      <section>
        <h3>Direct messages</h3>
        {isLoading ? (
          <p>Loading users...</p>
        ) : users.length === 0 ? (
          <p>No other users are registered yet.</p>
        ) : (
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
        )}
      </section>
      <section>
        <h3>Create a group</h3>
        {error && <div className="error" role="alert">{error}</div>}
        {success && <div className="success" role="status">{success}</div>}
        <form className="group-form" onSubmit={handleCreateGroup}>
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
            {isLoading ? (
              <p>Loading users...</p>
            ) : users.length === 0 ? (
              <p>No other users are available to add.</p>
            ) : (
              users.map((user) => (
                <label className="group-member" key={user.id}>
                  <input
                    type="checkbox"
                    checked={selectedMemberIds.includes(user.id)}
                    onChange={() => toggleMember(user.id)}
                  />
                  {user.username}
                </label>
              ))
            )}
          </fieldset>
          <button
            className="button"
            type="submit"
            disabled={isLoading || isSubmitting || !groupName.trim() || selectedMemberIds.length === 0}
          >
            {isSubmitting ? 'Creating...' : 'Create group'}
          </button>
        </form>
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