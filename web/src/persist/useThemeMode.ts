import { useSyncExternalStore } from "react";
import { appliedThemeMode, DEFAULT_THEME_MODE, subscribeTheme, type ThemeMode } from "./theme";

export const useThemeMode = (): ThemeMode => useSyncExternalStore(subscribeTheme, () => appliedThemeMode(), () => DEFAULT_THEME_MODE);
