import type {SliceRecord, SoundFontPresetId, StaveModeParam} from '../types/slice';

export type ScrollMode = 'continuous' | 'offscreen' | 'off';

interface PlayerPreferences {
  soundFont?: SoundFontPresetId;
  zoom?: number;
  dark?: boolean;
  scrollMode?: ScrollMode;
  layout?: SliceRecord['defaultLayout'];
  stave?: StaveModeParam;
}

const COOKIE_NAME = 'tabslice_preferences';
const STORAGE_KEY = 'tabslice:preferences:v1';
const COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

function readCookie(): string | undefined {
  try {
    const cookie = document.cookie.split(';').map((entry) => entry.trim())
      .find((entry) => entry.startsWith(`${COOKIE_NAME}=`));
    return cookie?.slice(COOKIE_NAME.length + 1);
  } catch {
    return undefined;
  }
}

function parsePreferences(value: string): PlayerPreferences | undefined {
  try {
    const saved = JSON.parse(decodeURIComponent(value)) as PlayerPreferences | null;
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return undefined;
    const {soundFont, zoom, dark, scrollMode, layout, stave} = saved;
    return {
      soundFont: soundFont === 'generaluser' || soundFont === 'fluidr3' || soundFont === 'musescore' || soundFont === 'sonivox'
        ? soundFont
        : undefined,
      zoom: typeof zoom === 'number' && zoom >= 0.6 && zoom <= 1.5 ? zoom : undefined,
      dark: typeof dark === 'boolean' ? dark : undefined,
      scrollMode: scrollMode === 'continuous' || scrollMode === 'offscreen' || scrollMode === 'off'
        ? scrollMode
        : undefined,
      layout: layout === 'page' || layout === 'horizontal' ? layout : undefined,
      stave: stave === 'default' || stave === 'scoretab' || stave === 'tab' || stave === 'score'
        ? stave
        : undefined,
    };
  } catch {
    return undefined;
  }
}

export function readPlayerPreferences(): PlayerPreferences {
  const cookie = readCookie();
  const fromCookie = cookie && parsePreferences(cookie);
  if (fromCookie) return fromCookie;

  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return (stored && parsePreferences(stored)) || {};
  } catch {
    return {};
  }
}

export function rememberPlayerPreferences(changes: PlayerPreferences): void {
  const value = encodeURIComponent(JSON.stringify({...readPlayerPreferences(), ...changes}));
  const attributes = window.location.protocol === 'https:'
    ? 'SameSite=None; Secure; Partitioned'
    : 'SameSite=Lax';

  try {
    document.cookie = `${COOKIE_NAME}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE}; ${attributes}`;
    if (readCookie() === value) return;
  } catch {
    // Sandboxed embeds may not have cookie access.
  }

  try {
    window.localStorage.setItem(STORAGE_KEY, value);
  } catch {
    // Play normally when the browser blocks both types of storage.
  }
}
