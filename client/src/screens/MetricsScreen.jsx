// MetricsScreen.jsx: live server dashboard, refreshed every second from GET /api/metrics
import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api/http.js';

const REFRESH_MS = 1000;
const big = { fontSize: '3.5rem', fontWeight: 700, lineHeight: 1.1, margin: 0 }; // large numbers for the projector

export function formatUptime(total) {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}h ${m}m ${s}s`;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function percent(part, whole) {
  return whole === 0 ? 0 : Math.round((part / whole) * 100);
}

export default function MetricsScreen({ onBack }) {
  const [m, setM] = useState(null);      // latest snapshot from the server
  const [error, setError] = useState('');
  const busy = useRef(false);            // true while a request is in flight

  useEffect(() => {
    let alive = true;                    // becomes false when the screen closes

    async function load() {
      if (busy.current) return;          // skip this tick if the last request has not finished
      busy.current = true;
      try {
        const data = await apiFetch('/api/metrics');
        if (alive) { setM(data); setError(''); }
      } catch {
        if (alive) setError('Cannot reach the server. Showing the last values.');
      } finally {
        busy.current = false;
      }
    }

    load();                              // first load right away
    const id = setInterval(load, REFRESH_MS);
    return () => { alive = false; clearInterval(id); }; // cleanup when the screen closes
  }, []);

  if (!m) {
    return (
      <main className="container">
        <p>{error || 'Loading metrics...'}</p>
        {onBack && <button onClick={onBack}>Back</button>}
      </main>
    );
  }

  const total = m.messages.total;
  return (
    <main className="container">
      <header>
        <h1>Server metrics</h1>
        {onBack && <button onClick={onBack}>Back</button>}
      </header>
      {error && <mark>{error}</mark>}

      <section className="grid">
        <article>
          <header>Connected sockets</header>
          <p style={big}>{m.active_connections}</p>
        </article>
        <article>
          <header>Messages per second</header>
          <p style={big}>{m.messages_per_sec.toFixed(1)}</p>
        </article>
        <article>
          <header>Uptime</header>
          <p style={big}>{formatUptime(m.uptime_s)}</p>
        </article>
      </section>

      <article>
        <header>Messages by protocol</header>
        <table>
          <thead>
            <tr><th>Protocol</th><th>Messages</th><th>Share</th></tr>
          </thead>
          <tbody>
            <tr><td>socket.io</td><td>{m.messages.socket}</td><td>{percent(m.messages.socket, total)}%</td></tr>
            <tr><td>REST</td><td>{m.messages.rest}</td><td>{percent(m.messages.rest, total)}%</td></tr>
            <tr><th>Total</th><th>{total}</th><th></th></tr>
          </tbody>
        </table>
        <progress value={m.messages.socket} max={total || 1} />
      </article>

      <article>
        <header>REST traffic</header>
        <table>
          <tbody>
            <tr><td>Requests per second</td><td>{m.rest_requests_per_sec.toFixed(1)}</td></tr>
            <tr><td>Bytes received</td><td>{formatBytes(m.rest_bytes.in)}</td></tr>
            <tr><td>Bytes sent</td><td>{formatBytes(m.rest_bytes.out)}</td></tr>
          </tbody>
        </table>
      </article>

      <article>
        <header>Online users ({m.online_users.length})</header>
        {m.online_users.length === 0
          ? <p>Nobody is online.</p>
          : <ul>{m.online_users.map(u => <li key={u.id}>{u.username}</li>)}</ul>}
      </article>
    </main>
  );
}