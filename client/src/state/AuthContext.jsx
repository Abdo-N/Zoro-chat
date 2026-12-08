import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  apiFetch,
  AUTH_EXPIRED_EVENT,
  AUTH_STORAGE_KEY,
} from '../api/http.js';
import {
  getState,
  logout as logoutFromStore,
  setState,
  subscribe,
  transport,
} from './store.jsx';

const AuthContext = createContext(null);

function validSession(session) {
  return typeof session?.token === 'string'
    && session.token.length > 0
    && Number.isSafeInteger(session.user?.id)
    && session.user.id > 0
    && typeof session.user.username === 'string';
}

function clearSavedSession() {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(AUTH_STORAGE_KEY);
  }
}

async function establishSession(session) {
  if (!validSession(session)) {
    throw new Error('The server returned an invalid authentication session');
  }

  window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(session));
  setState({ user: session.user, token: session.token, status: 'offline' });

  try {
    await transport.connect(session.token);
  } catch (error) {
    console.warn(
      'Signed in, but the socket is not connected yet; keeping the session while it retries:',
      error.message,
    );
  }

  return session.user;
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(getState().user);
  const [token, setToken] = useState(getState().token);
  const restoredSession = useRef(false);

  useEffect(() => {
    const unsubscribe = subscribe((state) => {
      setUser(state.user);
      setToken(state.token);
    });
    const handleExpiredSession = () => {
      clearSavedSession();
      logoutFromStore();
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, handleExpiredSession);

    if (!restoredSession.current) {
      restoredSession.current = true;
      const saved = window.localStorage.getItem(AUTH_STORAGE_KEY);

      if (saved) {
        let session;
        try {
          session = JSON.parse(saved);
        } catch {
          clearSavedSession();
        }

        if (session && !validSession(session)) clearSavedSession();
        if (validSession(session)) {
          setState({ user: session.user, token: session.token, status: 'offline' });
          transport.connect(session.token).catch((error) => {
            console.warn(
              'Could not connect the restored session yet; keeping it while the socket retries:',
              error.message,
            );
          });
        }
      }
    }

    return () => {
      unsubscribe();
      window.removeEventListener(AUTH_EXPIRED_EVENT, handleExpiredSession);
    };
  }, []);

  async function login(username, password) {
    const session = await apiFetch('/auth/login', {
      method: 'POST',
      body: { username, password },
      authenticated: false,
    });
    return establishSession(session);
  }

  async function register(username, password) {
    const session = await apiFetch('/auth/register', {
      method: 'POST',
      body: { username, password },
      authenticated: false,
    });
    return establishSession(session);
  }

  async function logout() {
    clearSavedSession();
    await logoutFromStore();
  }

  function updateUserProfile(profile) {
    if (!user || !profile || typeof profile !== 'object') {
      throw new TypeError('A signed-in user and profile update are required');
    }
    const updatedUser = { ...user, ...profile };
    window.localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify({
      token,
      user: updatedUser,
    }));
    setState({ user: updatedUser });
  }

  return (
    <AuthContext.Provider value={{ user, token, login, register, logout, updateUserProfile }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}