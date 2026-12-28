import type { DrawingTool } from "../api/generated/DrawingTool";
import type { Period } from "../api/generated/Period";
import { TOOLS } from "../chart/drawings/tools";
import { PERIODS, PERIOD_LABEL } from "./symbol";

export type HotkeyAction =
  | { kind: "search" }
  | { kind: "period"; period: Period }
  | { kind: "periodStep"; step: -1 | 1 }
  | { kind: "toggleLog" }
  | { kind: "indicators" }
  | { kind: "showWatchlist" }
  | { kind: "systemSettings" }
  | { kind: "overview" }
  | { kind: "snapshot"; mode: "download" | "copy" }
  | { kind: "jump" }
  | { kind: "jumpDayStep"; dir: -1 | 1 }
  | { kind: "jumpCalendar" }
  | { kind: "jumpLive" }
  | { kind: "codePanel" }
  | { kind: "bookReplay" }
  | { kind: "enlargeWindow" }
  | { kind: "command"; command: string };

export type HotkeyPage = "market" | "workspace" | "heatmap" | "etf" | "journal" | "backtest" | "board" | "requests";

export type PageHotkey = { kind: "page"; page: HotkeyPage };

export type WatchRowAct = "moveUp" | "moveDown" | "moveTop" | "blankAbove" | "remove" | "compare";

export type WatchRowHotkey = { kind: "watchRow"; act: WatchRowAct };

export type DrawingHotkey = { kind: "select" } | { kind: "magnet" } | { kind: "magnetStrength" } | { kind: "keepDrawing" } | { kind: "hideAll" } | { kind: "lockAll" } | { kind: "mode"; mode: "eraser" | "measure" } | { kind: "tool"; tool: DrawingTool };

const DRAWING_HOTKEY_KINDS: ReadonlySet<string> = new Set<DrawingHotkey["kind"]>(["select", "magnet", "magnetStrength", "keepDrawing", "hideAll", "lockAll", "mode", "tool"]);
const isDrawingHotkey = (effect: HotkeyActionDef["effect"]): effect is DrawingHotkey => DRAWING_HOTKEY_KINDS.has(effect.kind);
const isWatchRowHotkey = (effect: HotkeyActionDef["effect"]): effect is WatchRowHotkey => effect.kind === "watchRow";
const isPageHotkey = (effect: HotkeyActionDef["effect"]): effect is PageHotkey => effect.kind === "page";

export interface KeyLike {
  code: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

export type Layout = "desktop" | "phone";

export type KeyString = string;

export interface KeyCombo {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

export type HotkeyGroup = "general" | "chart" | "drawing" | "window" | "watch";

export const HOTKEY_GROUP_LABEL: Readonly<Record<HotkeyGroup, string>> = { general: "어디서나", chart: "차트", drawing: "그리기", window: "창과 레이아웃", watch: "목록" };

export interface HotkeyActionDef {
  readonly id: string;
  readonly name: string;
  readonly group: HotkeyGroup;
  readonly defaults: readonly KeyString[];
  readonly desktopOnly: boolean;
  readonly effect: HotkeyAction | PageHotkey | DrawingHotkey | WatchRowHotkey;
}

export type HotkeyOverrides = Readonly<Record<string, readonly KeyString[]>>;

export type ActionKeys = Readonly<Record<string, readonly KeyString[]>>;

export const periodActionId = (period: Period) => `period:${period}`;
export const toolActionId = (tool: DrawingTool) => `tool:${tool}`;

const PERIOD_DEFAULT_KEYS: Partial<Record<Period, readonly KeyString[]>> = {
  "1m": ["Digit1"],
  "3m": ["Digit2"],
  "5m": ["Digit3"],
  "10m": ["Digit4"],
  "15m": ["Digit5"],
  "30m": ["Digit6"],
  "60m": ["Digit7"],
  "120m": ["Digit8"],
  "240m": ["Digit9"],
  D: ["KeyD"],
  W: ["KeyW"],
  M: ["KeyM"],
  Q: ["KeyQ"],
  Y: ["KeyY"],
};

const TOOL_DEFAULT_KEYS: Partial<Record<DrawingTool, readonly KeyString[]>> = {
  trendline: ["KeyT", "Alt+KeyT"],
  hline: ["KeyH", "Alt+KeyH"],
  hray: ["Alt+KeyJ"],
  vline: ["Shift+KeyV", "Alt+KeyV"],
  rect: ["KeyR", "Alt+Shift+KeyR"],
  fib: ["KeyF", "Alt+KeyF"],
  text: ["KeyX"],
};

const action = (id: string, name: string, group: HotkeyGroup, defaults: readonly KeyString[], effect: HotkeyActionDef["effect"], desktopOnly = false): HotkeyActionDef =>
  ({ id, name, group, defaults, desktopOnly, effect });

const PAGE_NAMES: readonly (readonly [HotkeyPage, string])[] = [
  ["market", "시장"],
  ["workspace", "차트"],
  ["heatmap", "히트맵"],
  ["etf", "ETF"],
  ["journal", "매매 복기"],
  ["backtest", "백테스트"],
  ["board", "게시판"],
  ["requests", "요청사항"],
];

const command = (id: string, name: string, group: HotkeyGroup): HotkeyActionDef => action(id, name, group, [], { kind: "command", command: id }, true);

const ADDABLE_WINDOWS: readonly (readonly [kind: string, name: string])[] = [
  ["chart", "차트"],
  ["watchlist", "관심종목"],
  ["screener", "조건검색"],
  ["trades", "체결"],
  ["book", "10호가"],
  ["program", "프로그램 체결"],
  ["brokers", "거래원 입체분석"],
  ["order", "호가주문"],
  ["normal_order", "일반주문"],
  ["ranking", "순위"],
  ["premarket", "장전 동시호가"],
  ["themes", "테마 리더보드"],
  ["tape_matrix", "호가 미니 그리드"],
  ["whale", "고래 체결"],
  ["similar", "유사 패턴"],
  ["index_intraday", "지수 당일"],
  ["investors", "일별 투자자"],
  ["news", "뉴스"],
];

export const addWindowActionId = (kind: string) => `add-window-${kind}`;

export const HOTKEY_ACTIONS: readonly HotkeyActionDef[] = [
  action("search", "종목 검색", "general", ["Slash"], { kind: "search" }),
  ...PERIODS.map((period) => action(periodActionId(period), PERIOD_LABEL[period], "chart", PERIOD_DEFAULT_KEYS[period] ?? [], { kind: "period", period })),
  action("periodPrev", "이전 봉 주기", "chart", ["BracketLeft"], { kind: "periodStep", step: -1 }),
  action("periodNext", "다음 봉 주기", "chart", ["BracketRight"], { kind: "periodStep", step: 1 }),
  action("toggleLog", "로그 축 켜기/끄기", "chart", ["KeyL"], { kind: "toggleLog" }),
  action("indicators", "지표 추가", "chart", ["KeyI"], { kind: "indicators" }),
  action("showWatchlist", "관심종목 창 보이기", "window", ["Alt+KeyW"], { kind: "showWatchlist" }, true),
  action("systemSettings", "시스템 설정", "general", ["Alt+Comma"], { kind: "systemSettings" }),
  action("overview", "작업 화면 펼쳐 보기", "general", ["Backquote"], { kind: "overview" }, true),
  ...PAGE_NAMES.map(([page, name], index) => action(`page:${page}`, `${name} 열기`, "general", [`Alt+Digit${index + 1}`], { kind: "page", page }, true)),
  action("codePanel", "지표 코드 판 여닫기", "general", ["Ctrl+Backslash"], { kind: "codePanel" }, true),
  command("chat", "채팅 여닫기", "general"),
  command("theme", "다크·화이트 바꾸기", "general"),
  action("bookReplay", "호가 복기 켜기/끄기", "chart", ["Alt+KeyR"], { kind: "bookReplay" }, true),
  action("enlargeWindow", "누른 창 크게 보기", "window", ["Alt+KeyZ"], { kind: "enlargeWindow" }, true),
  command("layout-tidy", "가지런히 놓기", "window"),
  command("layout-placement-mode", "도킹·캔버스 바꾸기", "window"),
  ...ADDABLE_WINDOWS.map(([kind, name]) => command(addWindowActionId(kind), `${name} 창 더하기`, "window")),
  action("jump", "바로가기", "chart", ["Alt+KeyG"], { kind: "jump" }),
  action("jumpPrevDay", "전 거래일", "chart", ["Alt+ArrowLeft"], { kind: "jumpDayStep", dir: -1 }),
  action("jumpNextDay", "다음 거래일", "chart", ["Alt+ArrowRight"], { kind: "jumpDayStep", dir: 1 }),
  action("jumpCalendar", "과거 날짜 달력", "chart", ["Alt+Shift+KeyG"], { kind: "jumpCalendar" }),
  action("jumpLive", "실시간으로 복귀", "chart", ["Alt+End"], { kind: "jumpLive" }),
  action("snapshotDownload", "차트 이미지 내려받기", "chart", ["Alt+KeyS"], { kind: "snapshot", mode: "download" }),
  action("snapshotCopy", "차트 이미지 복사", "chart", ["Alt+Shift+KeyS"], { kind: "snapshot", mode: "copy" }, true),
  action("watchMoveUp", "줄 위로 옮기기", "watch", ["Alt+ArrowUp"], { kind: "watchRow", act: "moveUp" }),
  action("watchMoveDown", "줄 아래로 옮기기", "watch", ["Alt+ArrowDown"], { kind: "watchRow", act: "moveDown" }),
  action("watchMoveTop", "맨 위로 옮기기", "watch", ["Alt+Home"], { kind: "watchRow", act: "moveTop" }),
  action("watchBlankAbove", "위에 빈칸 넣기", "watch", ["Ctrl+Space"], { kind: "watchRow", act: "blankAbove" }),
  action("watchRemove", "줄 빼기 · 메모 지우기", "watch", ["Delete"], { kind: "watchRow", act: "remove" }),
  action("watchCompare", "비교 종목으로 추가", "watch", ["Shift+Enter"], { kind: "watchRow", act: "compare" }),
  action("select", "선택 도구", "drawing", ["KeyV"], { kind: "select" }, true),
  action("magnet", "자석 켜기/끄기", "drawing", ["KeyG"], { kind: "magnet" }, true),
  action("magnetStrength", "자석 세기 바꾸기", "drawing", ["Shift+KeyG"], { kind: "magnetStrength" }, true),
  action("keepDrawing", "연속 그리기", "drawing", ["Alt+KeyC"], { kind: "keepDrawing" }, true),
  action("hideAll", "모든 드로잉 숨기기", "drawing", ["Ctrl+Alt+KeyH"], { kind: "hideAll" }, true),
  action("lockAll", "모든 드로잉 잠그기", "drawing", ["Ctrl+Alt+KeyL"], { kind: "lockAll" }, true),
  action("mode:eraser", "지우개", "drawing", ["KeyE"], { kind: "mode", mode: "eraser" }, true),
  action("mode:measure", "빠른 측정", "drawing", ["KeyA"], { kind: "mode", mode: "measure" }, true),
  ...TOOLS.map((tool) => action(toolActionId(tool.tool), tool.label, "drawing", TOOL_DEFAULT_KEYS[tool.tool] ?? [], { kind: "tool", tool: tool.tool }, true)),
];

const ACTION_BY_ID: ReadonlyMap<string, HotkeyActionDef> = new Map(HOTKEY_ACTIONS.map((a) => [a.id, a]));

export const hotkeyAction = (id: string): HotkeyActionDef | undefined => ACTION_BY_ID.get(id);

const MODIFIER_CODES = ["ControlLeft", "ControlRight", "AltLeft", "AltRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight"];

const CODE_LABEL: Readonly<Record<string, string>> = {
  Slash: "/", Comma: ",", Period: ".", BracketLeft: "[", BracketRight: "]", Backslash: "\\", IntlBackslash: "\\", Semicolon: ";", Quote: "'", Backquote: "`", Minus: "-", Equal: "=",
  Space: "Space", Home: "Home", End: "End", PageUp: "PageUp", PageDown: "PageDown", Insert: "Insert",
  NumpadAdd: "Num +", NumpadSubtract: "Num -", NumpadMultiply: "Num *", NumpadDivide: "Num /", NumpadDecimal: "Num .",
  Escape: "Esc", Tab: "Tab", Enter: "Enter", NumpadEnter: "Enter", Delete: "Delete", Backspace: "Backspace",
  ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
  ControlLeft: "Ctrl", ControlRight: "Ctrl", AltLeft: "Alt", AltRight: "Alt", ShiftLeft: "Shift", ShiftRight: "Shift", MetaLeft: "⌘", MetaRight: "⌘",
};

const isKnownCode = (code: string) => /^(Key[A-Z]|Digit\d|Numpad\d|F([1-9]|1[0-2]))$/.test(code) || Object.hasOwn(CODE_LABEL, code);

const codeLabel = (code: string) => CODE_LABEL[code] ?? code.replace(/^(Key|Digit)/, "").replace(/^Numpad/, "Num ");

const keyStringOf = ({ code, ctrl, alt, shift }: KeyCombo): KeyString => [ctrl && "Ctrl", alt && "Alt", shift && "Shift", code].filter(Boolean).join("+");

export function comboOf(e: KeyLike): KeyCombo {
  return { code: e.code, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey };
}

export const keyOf = (e: KeyLike): KeyString => keyStringOf(comboOf(e));

export function parseKey(key: unknown): KeyCombo | null {
  if (typeof key !== "string") return null;
  const parts = key.split("+");
  const code = parts.pop() ?? "";
  const combo = { code, ctrl: parts.includes("Ctrl"), alt: parts.includes("Alt"), shift: parts.includes("Shift") };
  return isKnownCode(code) && keyStringOf(combo) === key ? combo : null;
}

const LOCKED_CODES: ReadonlySet<string> = new Set(["Escape", "Tab", "Enter", "NumpadEnter", "Delete", "Backspace", "F5", ...MODIFIER_CODES]);
const ARROW_CODES: ReadonlySet<string> = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const CHART_CTRL_CODES: ReadonlySet<string> = new Set(["KeyC", "KeyV", "KeyZ", "KeyY", "KeyS"]);
const BROWSER_CTRL_CODES: ReadonlySet<string> = new Set(["KeyW", "KeyT", "KeyN", "KeyR", "KeyL"]);

const WATCH_ROW_FREED_CODES: ReadonlySet<string> = new Set(["Delete", "Backspace"]);
const ENTER_CODES: ReadonlySet<string> = new Set(["Enter", "NumpadEnter"]);

const freedForWatchRow = ({ code, ctrl, alt, shift }: KeyCombo): boolean =>
  WATCH_ROW_FREED_CODES.has(code) || (ENTER_CODES.has(code) && (ctrl || alt || shift));

export function isLockedKey(combo: KeyCombo, group?: HotkeyGroup): boolean {
  if (group === "watch" && freedForWatchRow(combo)) return false;
  const { code, ctrl, alt, shift } = combo;
  if (LOCKED_CODES.has(code)) return true;
  if (ARROW_CODES.has(code)) return !alt && !ctrl;
  if (ctrl) return CHART_CTRL_CODES.has(code) || (!alt && !shift && BROWSER_CTRL_CODES.has(code));
  return shift && !alt && code === "Slash";
}

const isBindableKey = (key: unknown, group: HotkeyGroup | undefined): key is KeyString => {
  const combo = parseKey(key);
  return combo !== null && !isLockedKey(combo, group);
};

export function keyLabel(key: KeyString): string {
  const combo = parseKey(key);
  if (!combo) return key;
  return [combo.ctrl && "Ctrl", combo.alt && "Alt", combo.shift && "Shift", codeLabel(combo.code)].filter(Boolean).join("+");
}

export function keyCapsLabel(key: KeyString): string {
  const combo = parseKey(key);
  if (!combo) return key;
  return [combo.ctrl && "Ctrl", combo.alt && "Alt", combo.shift && "Shift", codeLabel(combo.code)].filter(Boolean).join(" ");
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((k, i) => k === b[i]);

const keyCache = new WeakMap<HotkeyOverrides, ActionKeys>();

export function actualKeys(overrides: HotkeyOverrides): ActionKeys {
  const cached = keyCache.get(overrides);
  if (cached) return cached;
  const keys = Object.fromEntries(HOTKEY_ACTIONS.map((a) => [a.id, overrides[a.id] ?? a.defaults]));
  keyCache.set(overrides, keys);
  return keys;
}

export const NO_HOTKEY_OVERRIDES: HotkeyOverrides = {};
export const DEFAULT_KEYS: ActionKeys = actualKeys(NO_HOTKEY_OVERRIDES);

const indexCache = new WeakMap<ActionKeys, ReadonlyMap<KeyString, HotkeyActionDef>>();

function keyIndex(keys: ActionKeys): ReadonlyMap<KeyString, HotkeyActionDef> {
  const cached = indexCache.get(keys);
  if (cached) return cached;
  const index = new Map<KeyString, HotkeyActionDef>();
  for (const a of HOTKEY_ACTIONS) for (const key of keys[a.id] ?? []) if (!index.has(key)) index.set(key, a);
  indexCache.set(keys, index);
  return index;
}

export const ownerOf = (keys: ActionKeys, key: KeyString): HotkeyActionDef | undefined => keyIndex(keys).get(key);

const SHIFT_IGNORED_WITH_CTRL: ReadonlySet<string> = new Set(["search", "hideAll"]);

function ownerIgnoringShift(e: KeyLike, keys: ActionKeys): HotkeyActionDef | undefined {
  const combo = comboOf(e);
  if (!combo.ctrl || !combo.shift) return undefined;
  const owner = ownerOf(keys, keyStringOf({ ...combo, shift: false }));
  return owner && SHIFT_IGNORED_WITH_CTRL.has(owner.id) ? owner : undefined;
}

export function findAction(e: KeyLike, keys: ActionKeys, layout: Layout): HotkeyActionDef | null {
  const found = ownerOf(keys, keyOf(e)) ?? ownerIgnoringShift(e, keys);
  return found && (layout === "desktop" || !found.desktopOnly) ? found : null;
}

export function matchHotkey(e: KeyLike, layout: Layout, keys: ActionKeys): HotkeyAction | null {
  const effect = findAction(e, keys, layout)?.effect;
  return effect && !isDrawingHotkey(effect) && !isWatchRowHotkey(effect) && !isPageHotkey(effect) ? effect : null;
}

export function matchPageHotkey(e: KeyLike, keys: ActionKeys): HotkeyPage | null {
  const effect = findAction(e, keys, "desktop")?.effect;
  return effect && isPageHotkey(effect) ? effect.page : null;
}

export const isEffectHotkey = (e: KeyLike, keys: ActionKeys, kind: HotkeyActionDef["effect"]["kind"]): boolean => findAction(e, keys, "desktop")?.effect.kind === kind;

export function matchWatchRowHotkey(e: KeyLike, keys: ActionKeys): WatchRowAct | null {
  const effect = ownerOf(keys, keyOf(e))?.effect;
  return effect && isWatchRowHotkey(effect) ? effect.act : null;
}

export function matchDrawingHotkey(e: KeyLike, keys: ActionKeys): DrawingHotkey | null {
  const effect = findAction(e, keys, "desktop")?.effect;
  return effect && isDrawingHotkey(effect) ? effect : null;
}

export type AddKeyResult =
  | { kind: "added"; hotkeys: HotkeyOverrides }
  | { kind: "taken"; by: HotkeyActionDef }
  | { kind: "locked" }
  | { kind: "owned" };

const keysOf = (overrides: HotkeyOverrides, id: string): readonly KeyString[] => overrides[id] ?? hotkeyAction(id)?.defaults ?? [];

function withKeys(overrides: HotkeyOverrides, id: string, keys: readonly KeyString[]): HotkeyOverrides {
  if (sameList(keysOf(overrides, id), keys)) return overrides;
  const { [id]: _, ...rest } = overrides;
  return sameList(keys, hotkeyAction(id)?.defaults ?? []) ? rest : { ...rest, [id]: keys };
}

export function addKey(overrides: HotkeyOverrides, id: string, key: KeyString): AddKeyResult {
  if (!isBindableKey(key, hotkeyAction(id)?.group)) return { kind: "locked" };
  if (keysOf(overrides, id).includes(key)) return { kind: "owned" };
  const by = ownerOf(actualKeys(overrides), key);
  return by ? { kind: "taken", by } : { kind: "added", hotkeys: withKeys(overrides, id, [...keysOf(overrides, id), key]) };
}

export function moveKey(overrides: HotkeyOverrides, id: string, key: KeyString): HotkeyOverrides {
  const result = addKey(overrides, id, key);
  if (result.kind === "added") return result.hotkeys;
  if (result.kind !== "taken") return overrides;
  const without = withKeys(overrides, result.by.id, keysOf(overrides, result.by.id).filter((k) => k !== key));
  return withKeys(without, id, [...keysOf(without, id), key]);
}

export function removeKey(overrides: HotkeyOverrides, id: string, key: KeyString): HotkeyOverrides {
  return withKeys(overrides, id, keysOf(overrides, id).filter((k) => k !== key));
}

export function resetAction(overrides: HotkeyOverrides, id: string): HotkeyOverrides {
  const defaults = hotkeyAction(id)?.defaults ?? [];
  const keys = actualKeys(overrides);
  let next = overrides;
  for (const key of defaults) {
    const owner = ownerOf(keys, key);
    if (owner && owner.id !== id) next = withKeys(next, owner.id, keysOf(next, owner.id).filter((k) => k !== key));
  }
  return withKeys(next, id, defaults);
}

export const resetAllActions = (): HotkeyOverrides => NO_HOTKEY_OVERRIDES;

export function parseHotkeys(raw: unknown): { hotkeys: HotkeyOverrides; clean: boolean } {
  if (raw === undefined) return { hotkeys: NO_HOTKEY_OVERRIDES, clean: true };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { hotkeys: {}, clean: false };
  let clean = true;
  const given = new Map<string, readonly KeyString[]>();
  for (const [id, value] of Object.entries(raw)) {
    const group = ACTION_BY_ID.get(id)?.group;
    if (group === undefined || !Array.isArray(value)) { clean = false; continue; }
    const kept = value.filter((key, i): key is KeyString => isBindableKey(key, group) && value.indexOf(key) === i);
    if (kept.length !== value.length) clean = false;
    given.set(id, kept);
  }
  const claimed = new Set<KeyString>();
  const resolved = new Map<string, readonly KeyString[]>();
  for (const a of HOTKEY_ACTIONS) {
    const wanted = given.get(a.id);
    if (wanted === undefined) continue;
    const kept = wanted.filter((key) => !claimed.has(key));
    if (kept.length !== wanted.length) clean = false;
    kept.forEach((key) => claimed.add(key));
    resolved.set(a.id, kept);
  }
  for (const a of HOTKEY_ACTIONS) {
    if (resolved.has(a.id)) continue;
    const kept = a.defaults.filter((key) => !claimed.has(key));
    kept.forEach((key) => claimed.add(key));
    resolved.set(a.id, kept);
  }
  const hotkeys: Record<string, readonly KeyString[]> = {};
  for (const a of HOTKEY_ACTIONS) {
    const kept = resolved.get(a.id) ?? [];
    if (!sameList(kept, a.defaults)) hotkeys[a.id] = kept;
  }
  return { hotkeys, clean };
}

export const shortcutOf = (keys: ActionKeys, id: string): string | undefined => {
  const key = keys[id]?.[0];
  return key === undefined ? undefined : keyLabel(key);
};

export const shortcutPreferringAlt = (keys: ActionKeys, id: string): string | undefined => {
  const list = keys[id] ?? [];
  const key = list.find((k) => parseKey(k)?.alt) ?? list[0];
  return key === undefined ? undefined : keyLabel(key);
};

export const keyTitle = (label: string, keys: ActionKeys, id: string): string => {
  const shortcut = shortcutOf(keys, id);
  return shortcut ? `${label} (${shortcut})` : label;
};

const ARIA_NAMED_CODES = /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|Insert|Delete|Backspace|Enter|Space|Tab|Escape|F\d{1,2})$/;

export function ariaKeyShortcut(key: KeyString): string {
  const combo = parseKey(key);
  if (!combo) return key;
  const { code } = combo;
  const base = ARIA_NAMED_CODES.test(code) ? code : code === "NumpadEnter" ? "Enter" : /^(Key[A-Z]|Digit\d)$/.test(code) ? code.replace(/^(Key|Digit)/, "") : codeLabel(code);
  return [combo.ctrl && "Control", combo.alt && "Alt", combo.shift && "Shift", base].filter(Boolean).join("+");
}

export const ariaShortcutsOf = (keys: ActionKeys, ids: readonly string[]): string =>
  ids.flatMap((id) => keys[id] ?? []).map(ariaKeyShortcut).join(" ");

export const allShortcutsOf = (keys: ActionKeys, id: string): string => (keys[id] ?? []).map(keyLabel).join(" / ");

const escapeForPattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
const KEY_NAME_PATTERN = [...new Set([...Object.values(CODE_LABEL), "?"])]
  .sort((a, b) => b.length - a.length)
  .map(escapeForPattern)
  .concat("Num \\d", "F\\d{1,2}", "[A-Z0-9]")
  .join("|");
const ONE_KEY_PATTERN = `(?:(?:Ctrl|Alt|Shift)[+ ])*(?:${KEY_NAME_PATTERN})`;
const KEYS_IN_TITLE = new RegExp(` \\(${ONE_KEY_PATTERN}(?:(?: / | 또는 )${ONE_KEY_PATTERN})*\\)`, "g");

export const titleWithoutKeys = (title: string): string => title.replace(KEYS_IN_TITLE, "");

export const searchTitle = (keys: ActionKeys): string => {
  const shown = (keys.search ?? []).slice(0, 2).map(keyLabel).join(" 또는 ");
  return shown ? `종목 검색 (${shown})` : "종목 검색";
};
