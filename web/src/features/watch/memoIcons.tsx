import { Icon } from "../../ui/icons";

export const MEMO_ICONS = {
  star: { label: "별", path: "M12 4l2.4 5 5.6.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.6-.8z" },
  flag: { label: "깃발", path: "M6 21V4h11l-2.5 4L17 12H6" },
  bolt: { label: "번개", path: "M13 3L5 14h6l-1 7 8-11h-6z" },
  eye: { label: "눈", path: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6" },
  clock: { label: "시계", path: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7v5l3 2" },
  pin: { label: "핀", path: "M9 4h6l-1 6 3 3H7l3-3zM12 13v7" },
  chip: { label: "반도체", path: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4" },
  battery: { label: "배터리", path: "M3 8h15v8H3zM21 11v2M7 11v2M11 11v2" },
  flask: { label: "플라스크", path: "M9 3h6M10 3v6l-5 10h14L14 9V3" },
  ship: { label: "배", path: "M3 14h18l-3 6H6zM7 14V8h10v6M12 8V4" },
  coin: { label: "돈", path: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M9 9l1.5 6L12 10l1.5 5L15 9" },
  heart: { label: "하트", path: "M12 20S4 15 4 9a4 4 0 0 1 8-1 4 4 0 0 1 8 1c0 6-8 11-8 11z" },
  check: { label: "체크", path: "M5 12l5 5 9-10" },
} as const;

export type MemoIconName = keyof typeof MEMO_ICONS;

export const MEMO_ICON_NAMES = Object.keys(MEMO_ICONS) as readonly MemoIconName[];

const isMemoIcon = (icon: string): icon is MemoIconName => Object.hasOwn(MEMO_ICONS, icon);

export const memoIconLabel = (icon: string): string | null => (isMemoIcon(icon) ? MEMO_ICONS[icon].label : null);

export function MemoIcon({ icon, size = 14 }: { icon: string | undefined; size?: number }) {
  return icon !== undefined && isMemoIcon(icon) ? <Icon size={size} path={MEMO_ICONS[icon].path} /> : null;
}
