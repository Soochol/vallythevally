import { type HexColor, isHexColor, normalizeHex } from "../lib/colors";
import { createRecentListStore } from "./recentList";

const store = createRecentListStore<HexColor>(
  "vv.recent-colors.v1",
  8,
  (item) => (typeof item === "string" && isHexColor(item) ? normalizeHex(item) : null),
);

export const rememberColor = store.remember;
export const readRecent = store.read;
export const useRecentColors = store.useRecent;
