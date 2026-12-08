export const DEFAULT_AMBIENCE = Object.freeze({ season: 'none', weather: 'none' });

const AMBIENCE_STORAGE_KEY = 'zoro-chat-ambience';
const SEASONS = new Set(['none', 'spring', 'summer', 'autumn', 'winter']);
const WEATHER = new Set(['none', 'snow', 'rain', 'leaves']);

export function getAmbienceForAccount(storage, accountId) {
  if (!Number.isSafeInteger(accountId) || accountId < 1) {
    throw new TypeError('A valid signed-in account is required');
  }
  try {
    const saved = JSON.parse(storage.getItem(AMBIENCE_STORAGE_KEY) || '{}');
    const ambience = saved?.[accountId];
    return {
      season: SEASONS.has(ambience?.season) ? ambience.season : 'none',
      weather: WEATHER.has(ambience?.weather) ? ambience.weather : 'none',
    };
  } catch (error) {
    console.warn('Could not read chat ambience settings:', error.message);
    return { ...DEFAULT_AMBIENCE };
  }
}

export function saveAmbienceForAccount(storage, accountId, ambience) {
  if (!Number.isSafeInteger(accountId) || accountId < 1) {
    throw new TypeError('A valid signed-in account is required');
  }
  if (!SEASONS.has(ambience?.season) || !WEATHER.has(ambience?.weather)) {
    throw new RangeError('Choose an available season and chat weather effect');
  }

  let saved = {};
  try {
    saved = JSON.parse(storage.getItem(AMBIENCE_STORAGE_KEY) || '{}');
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
      throw new TypeError('Stored chat ambience must be an object');
    }
  } catch (error) {
    console.warn('Replacing invalid chat ambience settings:', error.message);
    saved = {};
  }
  saved[accountId] = { season: ambience.season, weather: ambience.weather };
  storage.setItem(AMBIENCE_STORAGE_KEY, JSON.stringify(saved));
  return saved[accountId];
}
