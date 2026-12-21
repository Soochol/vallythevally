import type { ThemeMode } from "../lib/colors";

export type { ThemeMode };
export type ThemeKey = `editorial-${ThemeMode}`;

export interface Theme {
  readonly mode: ThemeMode;
}

export const THEME_MODES = ["dark", "light"] as const satisfies readonly ThemeMode[];
export const THEME_KEYS = ["editorial-dark", "editorial-light"] as const satisfies readonly ThemeKey[];

export const THEME_STORAGE_KEY = "vally.theme";

export const DEFAULT_THEME_MODE: ThemeMode = "dark";
export const DEFAULT_THEME_KEY: ThemeKey = "editorial-dark";
export const DEFAULT_THEME: Theme = { mode: DEFAULT_THEME_MODE };

export const THEME_MODE_OPTIONS = [
  { value: "dark", label: "다크" },
  { value: "light", label: "화이트" },
] as const satisfies readonly { value: ThemeMode; label: string }[];

const THEME_BY_KEY: Record<ThemeKey, Theme> = {
  "editorial-dark": { mode: "dark" },
  "editorial-light": { mode: "light" },
};

const LEGACY_THEME_MAP: Record<string, Theme> = {
  dark: THEME_BY_KEY["editorial-dark"],
  light: THEME_BY_KEY["editorial-light"],
  bento: THEME_BY_KEY["editorial-dark"],
  "bento-dark": THEME_BY_KEY["editorial-dark"],
  "bento-light": THEME_BY_KEY["editorial-light"],
  "carbon-dark": THEME_BY_KEY["editorial-dark"],
  "carbon-light": THEME_BY_KEY["editorial-light"],
  "glass-dark": THEME_BY_KEY["editorial-dark"],
  "glass-light": THEME_BY_KEY["editorial-light"],
  "forest-dark": THEME_BY_KEY["editorial-dark"],
  "forest-light": THEME_BY_KEY["editorial-light"],
  carbon: THEME_BY_KEY["editorial-dark"],
  glass: THEME_BY_KEY["editorial-dark"],
  forest: THEME_BY_KEY["editorial-dark"],
};

const isThemeKey = (raw: unknown): raw is ThemeKey => typeof raw === "string" && (THEME_KEYS as readonly string[]).includes(raw);

export const themeKeyOf = (theme: Theme): ThemeKey => `editorial-${theme.mode}`;

export const themeFromKey = (key: ThemeKey): Theme => THEME_BY_KEY[key];

export function parseTheme(raw: unknown): Theme {
  if (typeof raw !== "string") return DEFAULT_THEME;
  if (isThemeKey(raw)) return THEME_BY_KEY[raw];
  return LEGACY_THEME_MAP[raw] ?? DEFAULT_THEME;
}

type ThemeStorage = Pick<Storage, "getItem" | "setItem">;

const browserStorage = (): ThemeStorage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function readTheme(storage: () => ThemeStorage | null = browserStorage): Theme {
  try {
    return parseTheme(storage()?.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME;
  }
}

export function writeTheme(theme: Theme, storage: () => ThemeStorage | null = browserStorage): void {
  try {
    storage()?.setItem(THEME_STORAGE_KEY, themeKeyOf(theme));
  } catch {
    return;
  }
}

const themeListeners = new Set<() => void>();

export function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  return () => void themeListeners.delete(listener);
}

export const appliedTheme = (root: HTMLElement = document.documentElement): Theme => parseTheme(root.dataset.theme);
export const appliedThemeMode = (root: HTMLElement = document.documentElement): ThemeMode => appliedTheme(root).mode;
export const appliedThemeKey = (root: HTMLElement = document.documentElement): ThemeKey => themeKeyOf(appliedTheme(root));

export function applyTheme(theme: Theme, root: HTMLElement = document.documentElement): void {
  root.dataset.theme = theme.mode;
  themeListeners.forEach((listener) => listener());
}

const themeFromStorageEvent = (event: StorageEvent): Theme | null =>
  event.key === null ? DEFAULT_THEME : event.key === THEME_STORAGE_KEY ? parseTheme(event.newValue) : null;

let followingOtherTabs = false;

function followThemeOfOtherTabs(): void {
  if (followingOtherTabs || typeof window === "undefined") return;
  followingOtherTabs = true;
  window.addEventListener("storage", (event) => {
    const theme = themeFromStorageEvent(event);
    if (theme !== null) applyTheme(theme);
  });
}

export function chooseTheme(theme: Theme): void {
  applyTheme(theme);
  writeTheme(theme);
}

export function chooseThemeMode(mode: ThemeMode): void {
  chooseTheme({ mode });
}

const storedValueOf = (storage: () => ThemeStorage | null): string | null => {
  try {
    return storage()?.getItem(THEME_STORAGE_KEY) ?? null;
  } catch {
    return null;
  }
};

export function readStoredThemeMigrating(storage: () => ThemeStorage | null = browserStorage): Theme {
  const theme = readTheme(storage);
  const stored = storedValueOf(storage);
  if (stored !== null && stored !== themeKeyOf(theme)) writeTheme(theme, storage);
  return theme;
}

export function applyStoredTheme(): Theme {
  const theme = readStoredThemeMigrating();
  applyTheme(theme);
  followThemeOfOtherTabs();
  return theme;
}
