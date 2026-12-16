import { type ActionKeys, type HotkeyActionDef, HOTKEY_ACTIONS, isLockedKey, keyLabel, parseKey } from "../../lib/hotkeys";

export type ModifierName = "Ctrl" | "Alt" | "Shift";

export type Modifiers = Readonly<Record<ModifierName, boolean>>;

export const NO_MODIFIERS: Modifiers = { Ctrl: false, Alt: false, Shift: false };

export const MODIFIER_NAMES: readonly ModifierName[] = ["Ctrl", "Alt", "Shift"];

export type KeyCell =
  | { readonly type: "key"; readonly code: string; readonly label: string; readonly span: number }
  | { readonly type: "modifier"; readonly modifier: ModifierName; readonly span: number }
  | { readonly type: "gap"; readonly span: number };

const letters = (codes: string, prefix: string): KeyCell[] => [...codes].map((c) => ({ type: "key", code: prefix + c, label: c, span: 2 }));

const punctuation = (...entries: readonly (readonly [code: string, label: string])[]): KeyCell[] => entries.map(([code, label]) => ({ type: "key", code, label, span: 2 }));

export const KEYBOARD_ROWS: readonly (readonly KeyCell[])[] = [
  [...letters("1234567890", "Digit"), ...punctuation(["Minus", "-"], ["Equal", "="])],
  [{ type: "gap", span: 1 }, ...letters("QWERTYUIOP", "Key"), ...punctuation(["BracketLeft", "["], ["BracketRight", "]"])],
  [{ type: "gap", span: 2 }, ...letters("ASDFGHJKL", "Key"), ...punctuation(["Semicolon", ";"], ["Quote", "'"])],
  [{ type: "modifier", modifier: "Shift", span: 3 }, ...letters("ZXCVBNM", "Key"), ...punctuation(["Comma", ","], ["Period", "."], ["Slash", "/"])],
  [
    { type: "modifier", modifier: "Ctrl", span: 3 },
    { type: "modifier", modifier: "Alt", span: 3 },
    { type: "key", code: "Space", label: "Space", span: 8 },
    { type: "key", code: "ArrowLeft", label: "←", span: 2 },
    { type: "key", code: "ArrowRight", label: "→", span: 2 },
    { type: "key", code: "End", label: "End", span: 3 },
  ],
];

export const KEYBOARD_COLUMNS = Math.max(...KEYBOARD_ROWS.map((row) => row.reduce((sum, cell) => sum + cell.span, 0)));

const PICTURE_CODES: ReadonlySet<string> = new Set(KEYBOARD_ROWS.flat().flatMap((cell) => (cell.type === "key" ? [cell.code] : [])));

export const comboKeyString = (code: string, mods: Modifiers): string => [...MODIFIER_NAMES.filter((name) => mods[name]), code].join("+");

export const activeModifiers = (mods: Modifiers): ModifierName[] => MODIFIER_NAMES.filter((name) => mods[name]);

export const sameModifiers = (a: Modifiers, b: Modifiers): boolean => MODIFIER_NAMES.every((name) => a[name] === b[name]);

export const unionModifiers = (a: Modifiers, b: Modifiers): Modifiers => ({ Ctrl: a.Ctrl || b.Ctrl, Alt: a.Alt || b.Alt, Shift: a.Shift || b.Shift });

export const toggleModifier = (mods: Modifiers, name: ModifierName): Modifiers => ({ ...mods, [name]: !mods[name] });

export interface OffPictureKey {
  readonly key: string;
  readonly action: HotkeyActionDef;
}

export interface KeymapView {
  readonly actionByCode: ReadonlyMap<string, HotkeyActionDef>;
  readonly offPicture: readonly OffPictureKey[];
  readonly boundCount: number;
}

export function keymapOf(keys: ActionKeys, mods: Modifiers): KeymapView {
  const actionByCode = new Map<string, HotkeyActionDef>();
  const offPicture: OffPictureKey[] = [];
  let boundCount = 0;
  for (const action of HOTKEY_ACTIONS) {
    for (const key of keys[action.id] ?? []) {
      const combo = parseKey(key);
      if (combo === null || !sameModifiers({ Ctrl: combo.ctrl, Alt: combo.alt, Shift: combo.shift }, mods)) continue;
      boundCount++;
      if (!PICTURE_CODES.has(combo.code)) offPicture.push({ key, action });
      else if (!actionByCode.has(combo.code)) actionByCode.set(combo.code, action);
    }
  }
  return { actionByCode, offPicture, boundCount };
}

export type CapState =
  | { readonly kind: "bound"; readonly action: HotkeyActionDef }
  | { readonly kind: "empty" }
  | { readonly kind: "locked" };

export function capStateOf(view: KeymapView, code: string, mods: Modifiers): CapState {
  const action = view.actionByCode.get(code);
  if (action !== undefined) return { kind: "bound", action };
  const combo = parseKey(comboKeyString(code, mods));
  return combo !== null && isLockedKey(combo) ? { kind: "locked" } : { kind: "empty" };
}

export function capName(view: KeymapView, code: string, mods: Modifiers): string {
  const state = capStateOf(view, code, mods);
  const label = keyLabel(comboKeyString(code, mods));
  if (state.kind === "bound") return `${label} ${state.action.name}`;
  return `${label} ${state.kind === "locked" ? "바꿀 수 없는 키" : "빈 키"}`;
}

export const capIdOf = (cell: Exclude<KeyCell, { type: "gap" }>): string => (cell.type === "modifier" ? `mod:${cell.modifier}` : cell.code);

interface CapPlacement {
  readonly id: string;
  readonly row: number;
  readonly center: number;
}

const PLACEMENTS: readonly CapPlacement[] = KEYBOARD_ROWS.flatMap((cells, row) => {
  let start = 0;
  return cells.flatMap((cell) => {
    const center = start + cell.span / 2;
    start += cell.span;
    return cell.type === "gap" ? [] : [{ id: capIdOf(cell), row, center }];
  });
});

export const FIRST_CAP_ID = PLACEMENTS[0]!.id;

export type CapMove = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

export function capAfterMove(fromId: string, move: CapMove): string {
  const from = PLACEMENTS.find((p) => p.id === fromId);
  if (from === undefined) return FIRST_CAP_ID;
  const sameRow = PLACEMENTS.filter((p) => p.row === from.row);
  const index = sameRow.indexOf(from);
  switch (move) {
    case "ArrowLeft":
      return sameRow[Math.max(0, index - 1)]!.id;
    case "ArrowRight":
      return sameRow[Math.min(sameRow.length - 1, index + 1)]!.id;
    case "Home":
      return sameRow[0]!.id;
    case "End":
      return sameRow.at(-1)!.id;
    case "ArrowUp":
    case "ArrowDown": {
      const targetRow = from.row + (move === "ArrowUp" ? -1 : 1);
      const candidates = PLACEMENTS.filter((p) => p.row === targetRow);
      if (candidates.length === 0) return from.id;
      return candidates.reduce((best, p) => (Math.abs(p.center - from.center) < Math.abs(best.center - from.center) ? p : best)).id;
    }
  }
}
