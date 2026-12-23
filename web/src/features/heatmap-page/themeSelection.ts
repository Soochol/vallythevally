import { create } from "zustand";

interface ThemeSelection {
  readonly themeId: string | null;
  select(themeId: string): void;
}

export const useThemeSelection = create<ThemeSelection>()((set) => ({
  themeId: null,
  select: (themeId) => set({ themeId }),
}));
