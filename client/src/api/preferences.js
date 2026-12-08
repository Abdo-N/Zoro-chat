import { apiFetch } from './http.js';

export const CHAT_THEMES = Object.freeze([
  { id: 'ocean', label: 'Ocean' },
  { id: 'midnight', label: 'Midnight' },
  { id: 'graphite', label: 'Graphite' },
  { id: 'violet-night', label: 'Violet Night' },
  { id: 'emerald-night', label: 'Emerald Night' },
  { id: 'forest', label: 'Forest' },
  { id: 'rose', label: 'Rose' },
  { id: 'sand', label: 'Sand' },
]);

export async function loadPreferences() {
  const result = await apiFetch('/preferences');
  if (!CHAT_THEMES.some(({ id }) => id === result?.theme)) {
    throw new Error('Server returned an unsupported chat theme');
  }
  return result;
}

export async function updateTheme(theme) {
  if (!CHAT_THEMES.some(({ id }) => id === theme)) {
    throw new RangeError('Choose an available chat theme');
  }
  const result = await apiFetch('/preferences', {
    method: 'PUT',
    body: { theme },
  });
  if (result?.theme !== theme) throw new Error('Server did not save the selected theme');
  return result;
}
