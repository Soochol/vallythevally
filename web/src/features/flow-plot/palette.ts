import type { FlowPalette } from "./types";

const FALLBACK_FONT_FAMILY = "sans-serif";
const FALLBACK_FONT_SIZE = "11px";

export function readFlowPalette(root: Element): FlowPalette {
  const styles = getComputedStyle(root);
  const token = (name: string, fallback: string): string => styles.getPropertyValue(name).trim() || fallback;
  const family = token("--font-num", FALLBACK_FONT_FAMILY);
  const size = token("--fs-xs", FALLBACK_FONT_SIZE);
  return {
    text: token("--text", "currentColor"),
    textMuted: token("--text-3", "currentColor"),
    lineSubtle: token("--line-subtle", "currentColor"),
    lineStrong: token("--line-strong", "currentColor"),
    up: token("--up", "currentColor"),
    down: token("--down", "currentColor"),
    upSoft: token("--up-soft", "transparent"),
    downSoft: token("--down-soft", "transparent"),
    surface: token("--surface", "transparent"),
    raised: token("--raised", "transparent"),
    labelFont: `500 ${size} ${family}`,
    tagFont: `600 ${size} ${family}`,
  };
}
