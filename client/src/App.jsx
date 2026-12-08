import { useEffect, useState } from 'react';
import { getState, subscribe } from './state/store.jsx';
import { useAuth } from './state/AuthContext.jsx';
import { loadPreferences, updateTheme } from './api/preferences.js';
import { getLocalProfile } from './state/localProfiles.js';
import ListScreen from './screens/ListScreen.jsx';
import ChatScreen from './screens/ChatScreen.jsx';
import MetricsScreen from './screens/MetricsScreen.jsx';
import AuthScreen from './screens/AuthScreen.jsx';
import ProfileDialog from './components/ProfileDialog.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import ChatMascot from './components/ChatMascot.jsx';
import {
  DEFAULT_AMBIENCE,
  getAmbienceForAccount,
  saveAmbienceForAccount,
} from './state/ambience.js';

function Avatar({ src, label }) {
  return (
    <span className="profile-avatar top-avatar" aria-hidden="true">
      {src ? <img src={src} alt="" /> : <span>{label?.charAt(0)?.toUpperCase() || '?'}</span>}
    </span>
  );
}

function WeatherOverlay({ weather }) {
  const particles = Array.from({ length: 8 }, (_, index) => {
    const leaf = ['🍂', '🍁', '🍃'][index % 3];
    return (
      <span
        key={`${weather}-${index}`}
        className={`weather-particle ${weather}`}
        style={{
          left: `${(index * 37 + 9) % 100}%`,
          animationDelay: `${-((index * 17) % 90) / 10}s`,
          animationDuration: `${weather === 'rain' ? 0.8 + (index % 4) * 0.12 : 12 + (index % 6) * 1.5}s`,
          '--fall-drift': `${((index % 5) - 2) * 18}px`,
        }}
        aria-hidden="true"
      >
        {weather === 'leaves' ? leaf : ''}
      </span>
    );
  });

  return <div className={`weather-overlay weather-${weather}`} aria-hidden="true">{particles}</div>;
}

export default function App() {
  const [state, setLocalState] = useState(getState());
  const [chatHop, setChatHop] = useState(null);
  const [showMetrics, setShowMetrics] = useState(false);
  const [profileTarget, setProfileTarget] = useState(null);
  const [, setProfileVersion] = useState(0);
  const [theme, setTheme] = useState('ocean');
  const [ambience, setAmbience] = useState({ ...DEFAULT_AMBIENCE });
  const [themeError, setThemeError] = useState('');
  const { logout, updateUserProfile } = useAuth();

  useEffect(() => subscribe(setLocalState), []);

  useEffect(() => {
    if (!chatHop) return undefined;
    const timer = window.setTimeout(() => setChatHop(null), 720);
    return () => window.clearTimeout(timer);
  }, [chatHop]);

  useEffect(() => {
    if (!state.user) {
      setShowMetrics(false);
      setProfileTarget(null);
      setTheme('ocean');
      setAmbience({ ...DEFAULT_AMBIENCE });
      setThemeError('');
      return undefined;
    }

    let active = true;
    loadPreferences()
      .then(({ theme: savedTheme }) => {
        if (active) setTheme(savedTheme);
      })
      .catch((error) => {
        if (active) setThemeError(error.message || 'Could not load your shared theme');
      });
    try {
      setAmbience(getAmbienceForAccount(window.localStorage, state.user.id));
    } catch (error) {
      if (active) setThemeError(error.message || 'Could not load your chat ambience');
    }
    return () => {
      active = false;
    };
  }, [state.user?.id]);

  async function handleThemeChange(nextTheme) {
    const previousTheme = theme;
    setTheme(nextTheme);
    setThemeError('');
    try {
      await updateTheme(nextTheme);
    } catch (error) {
      setTheme(previousTheme);
      setThemeError(error.message || 'Could not save your theme');
    }
  }

  function handleAmbienceChange(field, value) {
    const previousAmbience = ambience;
    const nextAmbience = { ...ambience, [field]: value };
    setAmbience(nextAmbience);
    setThemeError('');
    try {
      saveAmbienceForAccount(window.localStorage, state.user.id, nextAmbience);
    } catch (error) {
      setAmbience(previousAmbience);
      setThemeError(error.message || 'Could not save your chat ambience');
    }
  }

  function handleConversationSelect(from, to) {
    setChatHop({
      key: Date.now(),
      x: from.left + from.width / 2 - 14,
      y: from.top + from.height / 2 - 14,
      dx: to.left + to.width / 2 - from.left - from.width / 2,
      dy: to.top + to.height / 2 - from.top - from.height / 2,
    });
  }

  if (!state.user) {
    return <main className="auth-page"><AuthScreen /></main>;
  }
  if (showMetrics) {
    return <MetricsScreen onBack={() => setShowMetrics(false)} />;
  }

  const selfProfile = getLocalProfile(state.user.id, 'self');

  return (
    <main
      className="messenger-app"
      data-theme={theme}
      data-season={ambience.season}
      data-weather={ambience.weather}
    >
      <header className="app-topbar">
        <div className="brand-mark" aria-label="ZoroChat">
          <span className="brand-icon" aria-hidden="true">z</span>
          <span>ZoroChat</span>
        </div>
        <div className="topbar-actions">
          <button type="button" className="topbar-user" onClick={() => setProfileTarget({
            subject: 'self',
            title: state.user.username,
            isSelf: true,
          })}>
            <Avatar
              src={state.user.avatar_url || selfProfile.avatar}
              label={selfProfile.nickname || state.user.username}
            />
            <span>{selfProfile.nickname || state.user.username}</span>
            <span className={`status-pip ${state.status}`} />
          </button>
          <button type="button" className="topbar-icon metrics-trigger" onClick={() => setShowMetrics(true)} aria-label="Server metrics" title="Server metrics">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 19V5M4 19h17" />
              <path d="m7 15 4-4 3 2 5-6" />
              <path d="M16 7h3v3" />
            </svg>
          </button>
          <button type="button" className="topbar-icon" onClick={logout} aria-label="Log out" title="Log out">
            ↪
          </button>
        </div>
      </header>

      {themeError && <p className="global-toast" role="status">{themeError}</p>}
      <div className={`messenger-layout ${state.selectedConversation ? 'conversation-open' : ''}`}>
        <ErrorBoundary>
          <ListScreen onConversationSelect={handleConversationSelect} />
        </ErrorBoundary>
        <section className="chat-stage">
          {state.selectedConversation ? (
            <ErrorBoundary>
              <ChatScreen
                key={`${state.selectedConversation.type}:${state.selectedConversation.id}`}
                onEditProfile={(contact) => setProfileTarget({
                  subject: `user:${contact.id}`,
                  title: contact.username,
                  isSelf: false,
                })}
              />
            </ErrorBoundary>
          ) : (
            <div className="welcome-panel">
              <div className="welcome-illustration" aria-hidden="true">
                <span className="welcome-orbit orbit-one" />
                <span className="welcome-orbit orbit-two" />
                <ChatMascot className="welcome-mascot" />
                <span className="mascot-greeting">Hey!</span>
                <span className="mascot-sparkle sparkle-one">✦</span>
                <span className="mascot-sparkle sparkle-two">✧</span>
              </div>
              <p className="eyebrow">A LITTLE CLOSER</p>
              <h2>Good conversations start here.</h2>
              <p>Pick a chat from your inbox, or start a new one with someone you know.</p>
              <span className="welcome-hint">Your messages stay in sync across devices.</span>
            </div>
          )}
          {ambience.weather !== 'none' && state.selectedConversation && (
            <WeatherOverlay weather={ambience.weather} />
          )}
        </section>
      </div>
      {chatHop && (
        <ChatMascot
          key={chatHop.key}
          className="conversation-hop-mascot"
          style={{
            left: `${chatHop.x}px`,
            top: `${chatHop.y}px`,
            '--hop-x': `${chatHop.dx}px`,
            '--hop-y': `${chatHop.dy}px`,
            '--hop-x-30': `${chatHop.dx * 0.3}px`,
            '--hop-y-30': `${chatHop.dy * 0.3}px`,
            '--hop-x-70': `${chatHop.dx * 0.7}px`,
            '--hop-y-70': `${chatHop.dy * 0.7}px`,
          }}
        />
      )}

      {profileTarget && (
        <ProfileDialog
          accountId={state.user.id}
          subject={profileTarget.subject}
          title={profileTarget.title}
          isSelf={profileTarget.isSelf}
          avatarUrl={state.user.avatar_url || ''}
          theme={theme}
          onThemeChange={handleThemeChange}
          ambience={ambience}
          onAmbienceChange={handleAmbienceChange}
          onClose={() => setProfileTarget(null)}
          onSaved={(profileUpdate) => {
            if (profileUpdate) {
              updateUserProfile(profileUpdate);
            }
            setProfileVersion((version) => version + 1);
          }}
        />
      )}
    </main>
  );
}
