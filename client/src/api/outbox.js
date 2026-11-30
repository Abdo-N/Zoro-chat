// outbox.js: queue of messages the server has not confirmed yet (kept in localStorage)

const KEY = 'outbox';

function read() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || [];
  } catch {
    return [];
  }
}

function write(list) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch(err) {
    console.warn('outbox: could not save to localStorage', err)// storage full or blocked: keep going, chat must not crash
  }
}

export function add(msg) {
  const list = read();
  if (list.some(m => m.uuid === msg.uuid)) return;
  list.push(msg);
  write(list);
}

export function remove(uuid) {
  write(read().filter(m => m.uuid !== uuid));
}

export function all() {
  return read();
}