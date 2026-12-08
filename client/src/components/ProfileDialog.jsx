import { useEffect, useState } from 'react';
import { encodeAvatar } from '../api/avatar.js';
import { removeMyAvatar, saveMyAvatar } from '../api/profile.js';
import { CHAT_THEMES } from '../api/preferences.js';
import { getLocalProfile, saveLocalProfile } from '../state/localProfiles.js';

export default function ProfileDialog({
  accountId,
  subject,
  title,
  isSelf = false,
  avatarUrl = '',
  theme,
  onThemeChange,
  ambience,
  onAmbienceChange,
  onClose,
  onSaved,
}) {
  const [nickname, setNickname] = useState('');
  const [avatar, setAvatar] = useState('');
  const [error, setError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [savedAvatar, setSavedAvatar] = useState('');

  useEffect(() => {
    const profile = getLocalProfile(accountId, subject);
    setNickname(profile.nickname || '');
    const initialAvatar = isSelf ? avatarUrl : profile.avatar || '';
    setAvatar(initialAvatar);
    setSavedAvatar(initialAvatar);
    setError('');
  }, [accountId, subject, isSelf, avatarUrl]);

  async function handleAvatarChange(event) {
    try {
      setAvatar(await encodeAvatar(event.target.files?.[0]));
      setError('');
    } catch (err) {
      event.target.value = '';
      setError(err.message || 'Could not load profile picture');
    }
  }

  async function handleSave(event) {
    event.preventDefault();
    setIsSaving(true);
    try {
      let nextAvatarUrl = savedAvatar;
      if (isSelf && avatar !== savedAvatar) {
        const user = avatar ? await saveMyAvatar(avatar) : await removeMyAvatar();
        nextAvatarUrl = user.avatar_url || '';
      }
      saveLocalProfile(accountId, subject, { nickname, avatar: isSelf ? '' : avatar });
      onSaved(isSelf ? { avatar_url: nextAvatarUrl || undefined } : undefined);
      onClose();
    } catch (err) {
      setError(err.message || 'Could not save this profile');
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="profile-dialog" role="dialog" aria-modal="true" aria-labelledby="profile-title">
        <header className="dialog-heading">
          <div>
            <p className="eyebrow">{isSelf ? 'YOUR PROFILE' : 'LOCAL CONTACT CARD'}</p>
            <h2 id="profile-title">{title}</h2>
          </div>
          <button type="button" className="icon-button" aria-label="Close settings" onClick={onClose}>×</button>
        </header>
        <form onSubmit={handleSave}>
          <label className="avatar-editor">
            <span className="profile-avatar large">
              {avatar
                ? <img src={avatar} alt="" />
                : <span>{title.charAt(0).toUpperCase() || '?'}</span>}
            </span>
            <span>{avatar ? 'Change photo' : 'Add a photo'}</span>
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={handleAvatarChange} />
          </label>
          {avatar && (
            <button type="button" className="text-button avatar-remove" onClick={() => setAvatar('')}>
              Remove profile photo
            </button>
          )}
          <label htmlFor="profile-nickname">Nickname</label>
          <input
            id="profile-nickname"
            value={nickname}
            onChange={(event) => setNickname(event.target.value)}
            maxLength={40}
            placeholder={title}
          />
          <p className="field-note">
            {isSelf
              ? 'Your photo is shared with everyone. Your nickname stays private to this browser.'
              : 'This nickname and photo are private to this browser.'}
          </p>
          {isSelf && (
            <label htmlFor="chat-theme">Shared chat theme</label>
          )}
          {isSelf && (
            <select id="chat-theme" value={theme} onChange={(event) => onThemeChange(event.target.value)}>
              {CHAT_THEMES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </select>
          )}
          {isSelf && (
            <>
              <label htmlFor="chat-season">Seasonal chat background</label>
              <select
                id="chat-season"
                value={ambience.season}
                onChange={(event) => onAmbienceChange('season', event.target.value)}
              >
                <option value="none">Classic</option>
                <option value="spring">Spring</option>
                <option value="summer">Summer</option>
                <option value="autumn">Autumn</option>
                <option value="winter">Winter</option>
              </select>
              <label htmlFor="chat-weather">Chat weather effect</label>
              <select
                id="chat-weather"
                value={ambience.weather}
                onChange={(event) => onAmbienceChange('weather', event.target.value)}
              >
                <option value="none">Off</option>
                <option value="snow">Snowfall</option>
                <option value="rain">Rain</option>
                <option value="leaves">Falling leaves</option>
              </select>
              <p className="field-note">These visual effects are saved on this browser for your account.</p>
            </>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <button type="button" className="secondary-button" onClick={onClose} disabled={isSaving}>Cancel</button>
            <button type="submit" className="primary-button" disabled={isSaving}>
              {isSaving ? 'Saving…' : 'Save'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
