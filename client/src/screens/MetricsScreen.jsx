import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../api/http.js';

const REFRESH_MS = 1000;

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
  const [metrics, setMetrics] = useState(null);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState(null);
  const busy = useRef(false);

  useEffect(() => {
    let active = true;

    async function refresh() {
      if (busy.current) return;
      busy.current = true;
      try {
        const snapshot = await apiFetch('/api/metrics');
        if (active) {
          setMetrics(snapshot);
          setUpdatedAt(new Date());
          setError('');
        }
      } catch {
        if (active) setError('Metrics are temporarily unavailable. Showing the last snapshot.');
      } finally {
        busy.current = false;
      }
    }

    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  return (
    <main className="metrics-page">
      <header className="metrics-header">
        <div>
          <p className="metrics-eyebrow">LIVE OVERVIEW</p>
          <h1>Server metrics</h1>
          <p className="metrics-subtitle">
            Real-time health and traffic for your messaging server.
            {updatedAt && ` Updated ${updatedAt.toLocaleTimeString()}`}
          </p>
        </div>
        <button className="metrics-back" type="button" onClick={onBack} aria-label="Back to chats" title="Back to chats">
          ←
        </button>
      </header>

      {error && <p className="metrics-alert" role="status">{error}</p>}
      {!metrics ? (
        <div className="metrics-loading" role="status">Connecting to the metrics endpoint…</div>
      ) : (
        <>
          <section className="metrics-kpis" aria-label="Key metrics">
            <article className="metrics-card">
              <span className="metrics-card-label">Connected sockets</span>
              <strong>{metrics.active_connections}</strong>
              <span className="metrics-card-note">{metrics.online_users.length} online users</span>
            </article>
            <article className="metrics-card">
              <span className="metrics-card-label">Message throughput</span>
              <strong>{metrics.messages_per_sec.toFixed(1)}<small> / sec</small></strong>
              <span className="metrics-card-note">{metrics.messages.total} messages stored</span>
            </article>
            <article className="metrics-card">
              <span className="metrics-card-label">REST requests</span>
              <strong>{metrics.rest_requests_per_sec.toFixed(1)}<small> / sec</small></strong>
              <span className="metrics-card-note">Rolling 10-second rate</span>
            </article>
            <article className="metrics-card">
              <span className="metrics-card-label">Server uptime</span>
              <strong className="metrics-uptime">{formatUptime(metrics.uptime_s)}</strong>
              <span className="metrics-card-note">Since the last server start</span>
            </article>
          </section>

          <section className="metrics-panels">
            <article className="metrics-panel metrics-protocol">
              <div className="metrics-panel-heading">
                <div>
                  <h2>Messages by protocol</h2>
                  <p>Share of messages stored since startup</p>
                </div>
                <strong>{metrics.messages.total.toLocaleString()}<span> total</span></strong>
              </div>
              <div className="protocol-row">
                <div className="protocol-label"><span className="protocol-dot socket" /> Socket.IO <strong>{metrics.messages.socket.toLocaleString()}</strong></div>
                <div className="protocol-track"><span className="protocol-fill socket" style={{ width: `${percent(metrics.messages.socket, metrics.messages.total)}%` }} /></div>
                <span className="protocol-share">{percent(metrics.messages.socket, metrics.messages.total)}%</span>
              </div>
              <div className="protocol-row">
                <div className="protocol-label"><span className="protocol-dot rest" /> REST <strong>{metrics.messages.rest.toLocaleString()}</strong></div>
                <div className="protocol-track"><span className="protocol-fill rest" style={{ width: `${percent(metrics.messages.rest, metrics.messages.total)}%` }} /></div>
                <span className="protocol-share">{percent(metrics.messages.rest, metrics.messages.total)}%</span>
              </div>
            </article>

            <article className="metrics-panel metrics-traffic">
              <div className="metrics-panel-heading">
                <div>
                  <h2>REST traffic</h2>
                  <p>Traffic measured since startup</p>
                </div>
              </div>
              <div className="traffic-stats">
                <div><span>Data received</span><strong>{formatBytes(metrics.rest_bytes.in)}</strong></div>
                <div><span>Data sent</span><strong>{formatBytes(metrics.rest_bytes.out)}</strong></div>
              </div>
            </article>
          </section>

          <section className="metrics-panel metrics-online">
            <div className="metrics-panel-heading">
              <div>
                <h2>Online users</h2>
                <p>Accounts with at least one active Socket.IO connection</p>
              </div>
              <strong>{metrics.online_users.length}</strong>
            </div>
            {metrics.online_users.length === 0 ? (
              <p className="metrics-empty">No users are online right now.</p>
            ) : (
              <ul className="metrics-user-list">
                {metrics.online_users.map((user) => (
                  <li key={user.id}>
                    <span className="metrics-user-avatar">{user.username.charAt(0).toUpperCase()}</span>
                    <span>{user.username}</span>
                    <span className="metrics-online-dot" aria-label="Online" />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
