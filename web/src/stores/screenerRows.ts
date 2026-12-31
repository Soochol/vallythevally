import { create } from "zustand";

export interface OffLines {
  readonly screenId: string;
  readonly keys: readonly number[];
}

interface ScreenerRowsState {
  readonly off: Readonly<Record<string, OffLines>>;
  readonly folded: Readonly<Record<string, boolean>>;
  toggleLine(windowKey: string, screenId: string, key: number): void;
  setFolded(windowKey: string, folded: boolean): void;
}

const NO_KEYS: readonly number[] = [];

export const offKeysOf = (off: ScreenerRowsState["off"], windowKey: string, screenId: string | null): readonly number[] => {
  const held = off[windowKey];
  return held !== undefined && held.screenId === screenId ? held.keys : NO_KEYS;
};

export const useScreenerRowsStore = create<ScreenerRowsState>()((set) => ({
  off: {},
  folded: {},
  toggleLine: (windowKey, screenId, key) =>
    set(({ off }) => {
      const keys = offKeysOf(off, windowKey, screenId);
      return { off: { ...off, [windowKey]: { screenId, keys: keys.includes(key) ? keys.filter((held) => held !== key) : [...keys, key] } } };
    }),
  setFolded: (windowKey, folded) => set((state) => ({ folded: { ...state.folded, [windowKey]: folded } })),
}));
