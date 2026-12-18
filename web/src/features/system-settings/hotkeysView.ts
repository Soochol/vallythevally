import { type ActionKeys, type HotkeyActionDef, type HotkeyGroup, type HotkeyOverrides, HOTKEY_ACTIONS, HOTKEY_GROUP_LABEL, keyCapsLabel, keyLabel, parseKey } from "../../lib/hotkeys";

export const LOCKED_KEY_ROWS: readonly (readonly [keys: string, what: string])[] = [
  ["Esc", "그리기 끝내기 · 창 닫기"],
  ["Delete · Backspace", "고른 드로잉 지우기 (관심종목 동작에는 넣을 수 있음)"],
  ["Ctrl+C · Ctrl+V", "드로잉 복사 · 붙여넣기 (Shift·Alt를 더한 것 포함)"],
  ["Ctrl+Z · Ctrl+Y", "되돌리기 · 다시 하기 (Shift·Alt를 더한 것 포함)"],
  ["방향키", "고른 드로잉 옮기기"],
  ["Shift+/", "단축키 판 열기 · 차트 위에서는 드로잉 단축키 도움말"],
  ["Ctrl+W · T · N · R · L · F5", "브라우저가 쓰는 키"],
  ["Tab · Enter", "화면 이동과 선택 (Shift·Ctrl·Alt+Enter는 관심종목 동작에 넣을 수 있음)"],
];

const squeeze = (text: string) => text.toLowerCase().replaceAll(/\s+/g, "");

const squeezeKey = (text: string) => squeeze(text).replaceAll("+", "") || squeeze(text);

export function actionMatches(action: HotkeyActionDef, keys: ActionKeys, query: string): boolean {
  const wanted = squeeze(query);
  if (!wanted) return true;
  return squeeze(action.name).includes(wanted) || (keys[action.id] ?? []).some((key) => squeezeKey(keyLabel(key)) === squeezeKey(query));
}

export interface HotkeyGroupView {
  readonly group: HotkeyGroup;
  readonly label: string;
  readonly shown: readonly HotkeyActionDef[];
  readonly hiddenKeyless: number;
  readonly foldable: boolean;
}

export interface FoldState {
  readonly opened: ReadonlySet<HotkeyGroup>;
  readonly pinned: ReadonlySet<string>;
}

export const NO_FOLD_STATE: FoldState = { opened: new Set(), pinned: new Set() };

export function groupViews(keys: ActionKeys, query: string, fold: FoldState = NO_FOLD_STATE): readonly HotkeyGroupView[] {
  const searching = squeeze(query) !== "";
  return (Object.keys(HOTKEY_GROUP_LABEL) as HotkeyGroup[]).flatMap((group) => {
    const inGroup = HOTKEY_ACTIONS.filter((a) => a.group === group);
    const label = HOTKEY_GROUP_LABEL[group];
    if (searching) {
      const shown = inGroup.filter((a) => actionMatches(a, keys, query));
      return shown.length === 0 ? [] : [{ group, label, shown, hiddenKeyless: 0, foldable: false }];
    }
    const opened = fold.opened.has(group);
    const keyless = (a: HotkeyActionDef) => (keys[a.id] ?? []).length === 0;
    const visible = (a: HotkeyActionDef) => !keyless(a) || opened || fold.pinned.has(a.id);
    const shown = inGroup.filter(visible);
    const hiddenKeyless = inGroup.length - shown.length;
    return [{ group, label, shown, hiddenKeyless, foldable: opened || hiddenKeyless > 0 }];
  });
}

export const keylessCount = (keys: ActionKeys, group: HotkeyGroup): number => HOTKEY_ACTIONS.filter((a) => a.group === group && (keys[a.id] ?? []).length === 0).length;

export interface ChangedAction {
  readonly action: HotkeyActionDef;
  readonly now: string;
  readonly initial: string;
}

const labelsOf = (list: readonly string[]) => (list.length === 0 ? "없음" : list.map(keyLabel).join(", "));

export const changedActions = (overrides: HotkeyOverrides, keys: ActionKeys): readonly ChangedAction[] =>
  HOTKEY_ACTIONS.filter((a) => overrides[a.id] !== undefined).map((action) => ({ action, now: labelsOf(keys[action.id] ?? []), initial: labelsOf(action.defaults) }));

export function lockedReason(key: string): string {
  const combo = parseKey(key);
  if (!combo) return "";
  const { code, ctrl } = combo;
  if (code === "Escape") return "그리기 끝내기와 창 닫기에 쓰는 키입니다";
  if (code === "Delete" || code === "Backspace") return "고른 드로잉 지우기에 쓰는 키입니다";
  if (code.startsWith("Arrow")) return "고른 드로잉 옮기기에 쓰는 키입니다";
  if (code === "Tab" || code === "Enter" || code === "NumpadEnter") return "화면 이동과 선택에 쓰는 키입니다";
  if (code === "Slash") return "단축키 판과 드로잉 단축키 도움말을 여는 키입니다";
  if (ctrl && (code === "KeyC" || code === "KeyV")) return "드로잉 복사·붙여넣기에 쓰는 키입니다";
  if (ctrl && (code === "KeyZ" || code === "KeyY")) return "되돌리기·다시 하기에 쓰는 키입니다";
  return "브라우저가 쓰는 키입니다";
}

const MODIFIER_LABELS: ReadonlySet<string> = new Set(["Ctrl", "Alt", "Shift"]);

export function keyPieces(key: string): string[] {
  const tokens = keyCapsLabel(key).split(" ");
  let modifiers = 0;
  while (modifiers < tokens.length - 1 && MODIFIER_LABELS.has(tokens[modifiers]!)) modifiers++;
  return [...tokens.slice(0, modifiers), tokens.slice(modifiers).join(" ")];
}

export const lockedKeyPieces = (keysText: string): string[][] => keysText.split(" · ").map((group) => group.split("+"));
