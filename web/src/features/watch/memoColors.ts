export const MEMO_COLORS = {
  gray: "회색",
  yellow: "노랑",
  orange: "주황",
  green: "초록",
  teal: "청록",
  purple: "보라",
  pink: "분홍",
} as const;

export type MemoColorName = keyof typeof MEMO_COLORS;

export const MEMO_COLOR_NAMES = Object.keys(MEMO_COLORS) as readonly MemoColorName[];

export const isMemoColor = (color: string): color is MemoColorName => Object.hasOwn(MEMO_COLORS, color);

export const memoColorLabel = (color: string): string | null => (isMemoColor(color) ? MEMO_COLORS[color] : null);

export const memoColorToken = (color: MemoColorName): string => `var(--memo-${color})`;
