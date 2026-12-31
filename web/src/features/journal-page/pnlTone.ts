import { toneClass } from "./journalEngine";

export const pnlColor = (value: number): string => (value === 0 ? "var(--text-3)" : value < 0 ? "var(--down)" : "var(--up)");

export function pnlTone(value: number): string | undefined {
  const tone = toneClass(value);
  return tone === "" ? undefined : `jrn-${tone}`;
}
