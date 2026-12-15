// Your settings, saved in the database so they follow you to any device:
// personal minimums (including the distance safety margin and the route NOTAM
// distance), the display theme, and what the fuel plan suggests. Shared by the app and the Worker.
import { cleanMinimums, type Minimums } from './minimums';

export const THEMES = ['day', 'dusk', 'night'] as const;
export type Theme = (typeof THEMES)[number];

/** What the Route & fuel card suggests: quickest, least fuel, or Claude's pick. */
export const ALTITUDE_PICKS = ['time', 'fuel', 'ai'] as const;
export type AltitudePick = (typeof ALTITUDE_PICKS)[number];

export interface UserSettings {
  minimums: Minimums;
  theme: Theme;
  altitudePick: AltitudePick;
}

/** Keeps only known settings with sensible values; anything else becomes the default. */
export function cleanSettings(raw: unknown, fallbackTheme: Theme = 'day'): UserSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { minimums?: unknown; theme?: unknown; altitudePick?: unknown };
  return {
    minimums: cleanMinimums(r.minimums),
    theme: THEMES.includes(r.theme as Theme) ? (r.theme as Theme) : fallbackTheme,
    altitudePick: ALTITUDE_PICKS.includes(r.altitudePick as AltitudePick) ? (r.altitudePick as AltitudePick) : 'time',
  };
}
