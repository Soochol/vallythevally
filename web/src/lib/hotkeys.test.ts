import { describe, expect, test } from "vitest";
import { TOOLS } from "../chart/drawings/tools";
import { CREATABLE_WINDOW_KINDS, WINDOW_KINDS } from "../layout/kinds";
import { PERIODS } from "./symbol";
import {
  actualKeys, addKey, addWindowActionId, ariaShortcutsOf, DEFAULT_KEYS, findAction, HOTKEY_ACTIONS, hotkeyAction, keyCapsLabel, keyLabel, keyOf, matchDrawingHotkey, matchHotkey, matchPageHotkey,
  matchWatchRowHotkey, moveKey, ownerOf, parseHotkeys, parseKey, periodActionId, removeKey, resetAction, resetAllActions, searchTitle, titleWithoutKeys, toolActionId, type KeyLike, type HotkeyOverrides,
} from "./hotkeys";

const key = (code: string, mods: Partial<KeyLike> = {}): KeyLike => ({ code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
const global = (e: KeyLike, layout: "desktop" | "phone" = "desktop") => matchHotkey(e, layout, DEFAULT_KEYS);
const drawing = (e: KeyLike) => matchDrawingHotkey(e, DEFAULT_KEYS);
const keysOf = (o: HotkeyOverrides, id: string) => actualKeys(o)[id];

describe("동작 목록", () => {
  test("창 더하기 동작은 만들 수 있는 창 종류와 이름이 모두 같다", () => {
    const adding = HOTKEY_ACTIONS.filter((a) => a.id.startsWith("add-window-")).map((a) => [a.id, a.name]);
    expect(adding).toEqual(CREATABLE_WINDOW_KINDS.map((kind) => [addWindowActionId(kind), `${WINDOW_KINDS[kind].name} 창 더하기`]));
  });

  test("ID는 겹치지 않고 봉 주기 14개와 도구 44개를 모두 담는다", () => {
    expect(new Set(HOTKEY_ACTIONS.map((a) => a.id)).size).toBe(HOTKEY_ACTIONS.length);
    expect(PERIODS.every((p) => hotkeyAction(periodActionId(p)))).toBe(true);
    expect(TOOLS).toHaveLength(44);
    expect(TOOLS.every((t) => hotkeyAction(toolActionId(t.tool))?.group === "drawing")).toBe(true);
  });

  test("기본 실제 키에서 한 키 조합은 한 동작에만 있다", () => {
    const all = HOTKEY_ACTIONS.flatMap((a) => a.defaults);
    expect(new Set(all).size).toBe(all.length);
    expect(all.every((k) => parseKey(k) !== null)).toBe(true);
  });

  test("분기·연은 Q·Y다", () => {
    expect(global(key("KeyQ"))).toEqual({ kind: "period", period: "Q" });
    expect(global(key("KeyY"))).toEqual({ kind: "period", period: "Y" });
  });

  test("페이지는 Alt+1~8이고 화면 동작으로는 잡히지 않는다", () => {
    const pages = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => matchPageHotkey(key(`Digit${n}`, { altKey: true }), DEFAULT_KEYS));
    expect(pages).toEqual(["market", "workspace", "heatmap", "etf", "journal", "backtest", "board", "requests"]);
    expect(global(key("Digit1", { altKey: true }))).toBeNull();
    expect(matchPageHotkey(key("Digit1"), DEFAULT_KEYS)).toBeNull();
  });

  test("지우개·빠른 측정·모두 잠그기는 그리기 키다", () => {
    expect(drawing(key("KeyE"))).toEqual({ kind: "mode", mode: "eraser" });
    expect(drawing(key("KeyA"))).toEqual({ kind: "mode", mode: "measure" });
    expect(drawing(key("KeyL", { ctrlKey: true, altKey: true }))).toEqual({ kind: "lockAll" });
  });
});

describe("관심종목 줄 키", () => {
  test("기본 키는 Alt+↑↓, Alt+Home, Ctrl+Space, Delete, Shift+Enter이고 앱 전체 단축키로는 잡히지 않는다", () => {
    const row = (e: KeyLike) => matchWatchRowHotkey(e, DEFAULT_KEYS);
    expect(row(key("ArrowUp", { altKey: true }))).toBe("moveUp");
    expect(row(key("ArrowDown", { altKey: true }))).toBe("moveDown");
    expect(row(key("Home", { altKey: true }))).toBe("moveTop");
    expect(row(key("Space", { ctrlKey: true }))).toBe("blankAbove");
    expect(row(key("Delete"))).toBe("remove");
    expect(row(key("Enter", { shiftKey: true }))).toBe("compare");
    expect(row(key("ArrowUp"))).toBeNull();
    expect(row(key("KeyD"))).toBeNull();
    for (const e of [key("ArrowUp", { altKey: true }), key("Delete"), key("Space", { ctrlKey: true })]) expect(global(e)).toBeNull();
    expect(drawing(key("Delete"))).toBeNull();
  });

  test("바꾼 키를 따르고 원래 키는 더 이상 동작하지 않는다", () => {
    const keys = actualKeys({ watchBlankAbove: ["Alt+KeyB"], watchRemove: ["Backspace"] });
    expect(matchWatchRowHotkey(key("KeyB", { altKey: true }), keys)).toBe("blankAbove");
    expect(matchWatchRowHotkey(key("Space", { ctrlKey: true }), keys)).toBeNull();
    expect(matchWatchRowHotkey(key("Backspace"), keys)).toBe("remove");
    expect(matchWatchRowHotkey(key("Delete"), keys)).toBeNull();
    expect(ariaShortcutsOf(keys, ["watchBlankAbove", "watchRemove", "watchMoveUp"])).toBe("Alt+B Backspace Alt+ArrowUp");
  });

  test("Delete·Backspace와 수식키를 붙인 Enter는 관심종목 동작에만 넣을 수 있다", () => {
    expect(addKey({}, "watchCompare", "Backspace").kind).toBe("added");
    expect(addKey({}, "watchCompare", "Ctrl+Enter").kind).toBe("added");
    expect(addKey({}, "watchCompare", "Delete")).toMatchObject({ kind: "taken", by: { id: "watchRemove" } });
    expect(addKey({}, "watchCompare", "Enter").kind).toBe("locked");
    expect(addKey({}, "watchCompare", "ArrowUp").kind).toBe("locked");
    expect(addKey({}, periodActionId("10m"), "Backspace").kind).toBe("locked");
    expect(addKey({}, periodActionId("10m"), "Shift+Enter").kind).toBe("locked");
    expect(parseHotkeys({ watchRemove: ["Backspace", "Delete"], "period:10m": ["Backspace"] })).toEqual({ hotkeys: { "period:10m": [], watchRemove: ["Backspace", "Delete"] }, clean: false });
    expect(parseHotkeys({ watchRemove: ["Backspace", "Delete"], "period:Q": ["Backspace"] })).toEqual({ hotkeys: { "period:Q": [], watchRemove: ["Backspace", "Delete"] }, clean: false });
    expect(parseHotkeys({ watchRemove: ["Backspace"] })).toEqual({ hotkeys: { watchRemove: ["Backspace"] }, clean: true });
  });
});

describe("기본 키는 지금의 단축키와 같다", () => {
  test("자판 위치(event.code)로 판단하므로 한글 입력 상태의 D(ㅇ)도 일봉이다", () => {
    expect(global(key("KeyD"))).toEqual({ kind: "period", period: "D" });
    expect(global(key("KeyM"))).toEqual({ kind: "period", period: "M" });
  });

  test("검색은 / 만 기본 단축키다", () => {
    expect(global(key("Slash"))).toEqual({ kind: "search" });
    expect(global(key("KeyK", { ctrlKey: true }))).toBeNull();
    expect(global(key("KeyK", { metaKey: true }))).toBeNull();
    expect(global(key("KeyK"))).toBeNull();
  });

  test("수식키가 붙은 글자는 단축키가 아니다", () => {
    expect(global(key("KeyD", { ctrlKey: true }))).toBeNull();
    expect(global(key("KeyL", { shiftKey: true }))).toBeNull();
    expect(global(key("BracketRight"))).toEqual({ kind: "periodStep", step: 1 });
    expect(global(key("BracketLeft"))).toEqual({ kind: "periodStep", step: -1 });
  });

  test("숫자 1~9는 순서대로 분봉이고 옛 Shift+숫자는 비어 있다", () => {
    expect(global(key("Digit1"))).toEqual({ kind: "period", period: "1m" });
    expect(global(key("Digit2"))).toEqual({ kind: "period", period: "3m" });
    expect(global(key("Digit3"))).toEqual({ kind: "period", period: "5m" });
    expect(global(key("Digit4"))).toEqual({ kind: "period", period: "10m" });
    expect(global(key("Digit5"))).toEqual({ kind: "period", period: "15m" });
    expect(global(key("Digit6"))).toEqual({ kind: "period", period: "30m" });
    expect(global(key("Digit7"))).toEqual({ kind: "period", period: "60m" });
    expect(global(key("Digit8"))).toEqual({ kind: "period", period: "120m" });
    expect(global(key("Digit9"))).toEqual({ kind: "period", period: "240m" });
    expect(global(key("Digit1", { ctrlKey: true }))).toBeNull();
    for (const code of ["Digit1", "Digit3", "Digit6", "Digit8", "Digit9"] as const) {
      const shifted = key(code, { shiftKey: true });
      expect(findAction(shifted, DEFAULT_KEYS, "desktop")).toBeNull();
      expect(global(shifted)).toBeNull();
      expect(drawing(shifted)).toBeNull();
      expect(matchWatchRowHotkey(shifted, DEFAULT_KEYS)).toBeNull();
      expect(ownerOf(DEFAULT_KEYS, `Shift+${code}`)).toBeUndefined();
    }
    const periodRows = HOTKEY_ACTIONS.filter((a) => a.effect.kind === "period").map((a) => ({ id: a.id, name: a.name, defaults: a.defaults }));
    expect(periodRows).toContainEqual({ id: "period:120m", name: "120분", defaults: ["Digit8"] });
    expect(periodRows).toContainEqual({ id: "period:240m", name: "240분", defaults: ["Digit9"] });

    const step = (current: (typeof PERIODS)[number], dir: -1 | 1) => PERIODS[PERIODS.indexOf(current) + dir];
    expect(step("60m", 1)).toBe("120m");
    expect(step("120m", 1)).toBe("240m");
    expect(step("240m", 1)).toBe("D");
    expect(step("D", -1)).toBe("240m");
    expect(step("240m", -1)).toBe("120m");
    expect(step("120m", -1)).toBe("60m");
  });

  test("Alt+W는 데스크톱에서만 관심종목 창 보이기, W만 누르면 주봉", () => {
    expect(global(key("KeyW", { altKey: true }))).toEqual({ kind: "showWatchlist" });
    expect(global(key("KeyW", { altKey: true }), "phone")).toBeNull();
    expect(global(key("KeyW"))).toEqual({ kind: "period", period: "W" });
  });

  test("Alt+S는 차트 이미지 내려받기, Alt+Shift+S는 데스크톱에서만 복사", () => {
    expect(global(key("KeyS", { altKey: true }))).toEqual({ kind: "snapshot", mode: "download" });
    expect(global(key("KeyS", { altKey: true, shiftKey: true }))).toEqual({ kind: "snapshot", mode: "copy" });
    expect(global(key("KeyS", { altKey: true, shiftKey: true }), "phone")).toBeNull();
    expect(global(key("KeyS", { altKey: true }), "phone")).toEqual({ kind: "snapshot", mode: "download" });
    expect(global(key("KeyS"))).toBeNull();
    expect(global(key("KeyS", { altKey: true, ctrlKey: true }))).toBeNull();
  });

  test("I·L·Alt+,·Alt+G·과거 날짜 이동 단축키", () => {
    expect(global(key("KeyI"), "phone")).toEqual({ kind: "indicators" });
    expect(global(key("KeyL"))).toEqual({ kind: "toggleLog" });
    expect(global(key("Comma", { altKey: true }))).toEqual({ kind: "systemSettings" });
    expect(global(key("KeyG", { altKey: true }), "phone")).toEqual({ kind: "jump" });
    expect(global(key("KeyG", { altKey: true, shiftKey: true }))).toEqual({ kind: "jumpCalendar" });
    expect(global(key("ArrowLeft", { altKey: true }))).toEqual({ kind: "jumpDayStep", dir: -1 });
    expect(global(key("ArrowRight", { altKey: true }))).toEqual({ kind: "jumpDayStep", dir: 1 });
    expect(global(key("End", { altKey: true }))).toEqual({ kind: "jumpLive" });
  });

  test("드로잉 도구 키는 지금의 표 그대로다", () => {
    const tool = (code: string, mods: Partial<KeyLike> = {}) => drawing(key(code, mods));
    expect(tool("KeyT")).toEqual({ kind: "tool", tool: "trendline" });
    expect(tool("KeyT", { altKey: true })).toEqual({ kind: "tool", tool: "trendline" });
    expect(tool("KeyH")).toEqual({ kind: "tool", tool: "hline" });
    expect(tool("KeyH", { altKey: true })).toEqual({ kind: "tool", tool: "hline" });
    expect(tool("KeyJ", { altKey: true })).toEqual({ kind: "tool", tool: "hray" });
    expect(tool("KeyV", { shiftKey: true })).toEqual({ kind: "tool", tool: "vline" });
    expect(tool("KeyV", { altKey: true })).toEqual({ kind: "tool", tool: "vline" });
    expect(tool("KeyR")).toEqual({ kind: "tool", tool: "rect" });
    expect(tool("KeyR", { altKey: true, shiftKey: true })).toEqual({ kind: "tool", tool: "rect" });
    expect(tool("KeyF")).toEqual({ kind: "tool", tool: "fib" });
    expect(tool("KeyF", { altKey: true })).toEqual({ kind: "tool", tool: "fib" });
    expect(tool("KeyX")).toEqual({ kind: "tool", tool: "text" });
  });

  test("V·G·Shift+G·Alt+C·Ctrl+Alt+H는 드로잉 동작이다", () => {
    expect(drawing(key("KeyV"))).toEqual({ kind: "select" });
    expect(drawing(key("KeyG"))).toEqual({ kind: "magnet" });
    expect(drawing(key("KeyG", { shiftKey: true }))).toEqual({ kind: "magnetStrength" });
    expect(drawing(key("KeyC", { altKey: true }))).toEqual({ kind: "keepDrawing" });
    expect(drawing(key("KeyH", { ctrlKey: true, altKey: true }))).toEqual({ kind: "hideAll" });
    expect(drawing(key("KeyH", { metaKey: true, altKey: true }))).toEqual({ kind: "hideAll" });
  });

  test("모든 드로잉 숨기기는 지금처럼 Shift가 눌려 있어도 먹는다", () => {
    expect(global(key("KeyK", { ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(global(key("KeyK", { metaKey: true, shiftKey: true }), "phone")).toBeNull();
    expect(drawing(key("KeyH", { ctrlKey: true, altKey: true, shiftKey: true }))).toEqual({ kind: "hideAll" });
    expect(drawing(key("KeyH", { ctrlKey: true, shiftKey: true }))).toBeNull();
  });

  test("Shift를 무시하는 키도 다른 동작이 그 조합을 쓰면 그 동작이 이긴다", () => {
    const keys = actualKeys({ search: ["Ctrl+KeyK"], "tool:text": ["Ctrl+Shift+KeyK"] });
    expect(matchHotkey(key("KeyK", { ctrlKey: true, shiftKey: true }), "desktop", keys)).toBeNull();
    expect(matchDrawingHotkey(key("KeyK", { ctrlKey: true, shiftKey: true }), keys)).toEqual({ kind: "tool", tool: "text" });
    expect(matchHotkey(key("KeyK", { ctrlKey: true }), "desktop", keys)).toEqual({ kind: "search" });
  });

  test("지금 단축키가 아니던 키는 아무 동작도 찾지 않는다", () => {
    for (const e of [key("KeyB"), key("KeyB", { altKey: true }), key("KeyG", { altKey: true, ctrlKey: true })]) {
      expect(findAction(e, DEFAULT_KEYS, "desktop")).toBeNull();
    }
  });

  test("전역 검사는 드로잉 키를, 드로잉 검사는 전역 키를 건너뛴다", () => {
    expect(global(key("KeyT"))).toBeNull();
    expect(drawing(key("KeyD"))).toBeNull();
  });
});

describe("키 글자", () => {
  test("지금 글자와 같다", () => {
    expect(keyLabel("Slash")).toBe("/");
    expect(keyLabel("Ctrl+KeyK")).toBe("Ctrl+K");
    expect(keyLabel("Alt+Comma")).toBe("Alt+,");
    expect(keyLabel("Shift+Digit1")).toBe("Shift+1");
    expect(keyLabel("Alt+Shift+KeyS")).toBe("Alt+Shift+S");
    expect(keyLabel("BracketLeft")).toBe("[");
  });

  test("키 이벤트에서 저장하는 모양을 만든다. ⌘는 Ctrl이다", () => {
    expect(keyOf(key("KeyK", { metaKey: true }))).toBe("Ctrl+KeyK");
    expect(keyOf(key("KeyS", { shiftKey: true, altKey: true }))).toBe("Alt+Shift+KeyS");
  });

  test("순서가 틀리거나 모르는 키는 읽지 않는다", () => {
    expect(parseKey("Shift+Alt+KeyR")).toBeNull();
    expect(parseKey("Alt+Alt+KeyR")).toBeNull();
    expect(parseKey("Hyper+KeyR")).toBeNull();
    expect(parseKey("KeyZZ")).toBeNull();
    expect(parseKey("")).toBeNull();
    expect(parseKey(3)).toBeNull();
    for (const name of ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"]) expect(parseKey(name), name).toBeNull();
  });

  test("검색 칸 제목은 앞 키 둘을 보이고, 키가 없으면 글자와 괄호를 뺀다", () => {
    expect(searchTitle(DEFAULT_KEYS)).toBe("종목 검색 (/)");
    expect(searchTitle(actualKeys({ search: ["Slash", "KeyB"] }))).toBe("종목 검색 (/ 또는 B)");
    expect(searchTitle(actualKeys({ search: ["KeyB"] }))).toBe("종목 검색 (B)");
    expect(searchTitle(actualKeys({ search: [] }))).toBe("종목 검색");
  });
});

describe("키 더하기", () => {
  test("빈 키에 B를 더하면 된다", () => {
    const result = addKey({}, toolActionId("ray"), "KeyB");
    expect(result.kind).toBe("added");
    if (result.kind === "added") expect(keysOf(result.hotkeys, toolActionId("ray"))).toEqual(["KeyB"]);
  });

  test("일에 W를 더하면 주가 쓴다고 알린다", () => {
    const result = addKey({}, periodActionId("D"), "KeyW");
    expect(result.kind === "taken" && result.by.id).toBe(periodActionId("W"));
  });

  test("바꿀 수 없는 키는 더하지 않는다", () => {
    for (const k of ["Ctrl+KeyW", "Escape", "Shift+ShiftLeft", "ControlLeft", "Ctrl+Shift+KeyZ", "ArrowLeft", "Shift+ArrowLeft", "F5", "Tab", "Ctrl+KeyC", "not a key"]) {
      expect(addKey({}, periodActionId("10m"), k).kind, k).toBe("locked");
    }
    expect(addKey({}, periodActionId("10m"), "Ctrl+Shift+KeyW").kind).toBe("added");
    expect(addKey({}, periodActionId("10m"), "Ctrl+ArrowUp").kind).toBe("added");
    expect(addKey({}, periodActionId("10m"), "Alt+ArrowUp")).toMatchObject({ kind: "taken", by: { id: "watchMoveUp" } });
    expect(addKey({}, periodActionId("10m"), "Alt+ArrowLeft")).toMatchObject({ kind: "taken", by: { id: "jumpPrevDay" } });
  });

  test("차트의 고정 분기가 먼저 가로채는 키도 더하지 않는다", () => {
    for (const k of ["Ctrl+Alt+KeyZ", "Ctrl+Shift+KeyC", "Ctrl+Shift+KeyV", "Ctrl+Shift+KeyY", "Ctrl+Alt+KeyC", "Shift+Slash"]) {
      expect(addKey({}, "search", k).kind, k).toBe("locked");
    }
    expect(addKey({}, "search", "Alt+Shift+Slash").kind).toBe("added");
  });

  test("숫자패드 키는 글자가 보이고 + 키도 지워지지 않는다", () => {
    expect(keyCapsLabel("NumpadAdd")).toBe("Num +");
    expect(keyCapsLabel("Alt+Shift+NumpadAdd")).toBe("Alt Shift Num +");
    expect(keyCapsLabel("Ctrl+KeyK")).toBe("Ctrl K");
    expect(keyLabel("Alt+NumpadAdd")).toBe("Alt+Num +");
  });

  test("이 동작이 이미 가진 키는 이미 있다고 알린다", () => {
    expect(addKey({}, periodActionId("D"), "KeyD").kind).toBe("owned");
  });
});

describe("옮기기·빼기·기본값", () => {
  test("옮기면 W는 일에만 있고 주에는 없다", () => {
    const moved = moveKey({}, periodActionId("D"), "KeyW");
    expect(keysOf(moved, periodActionId("D"))).toEqual(["KeyD", "KeyW"]);
    expect(keysOf(moved, periodActionId("W"))).toEqual([]);
    expect(findAction(key("KeyW"), actualKeys(moved), "desktop")?.id).toBe(periodActionId("D"));
  });

  test("쓰는 동작이 없으면 옮기기는 더하기와 같고, 바꿀 수 없는 키는 그대로 둔다", () => {
    expect(keysOf(moveKey({}, toolActionId("ray"), "KeyB"), toolActionId("ray"))).toEqual(["KeyB"]);
    const o = {};
    expect(moveKey(o, toolActionId("ray"), "Escape")).toBe(o);
  });

  test("빼면 그 동작은 키가 없다", () => {
    const removed = removeKey({}, "toggleLog", "KeyL");
    expect(keysOf(removed, "toggleLog")).toEqual([]);
    expect(findAction(key("KeyL"), actualKeys(removed), "desktop")).toBeNull();
    expect(removeKey(removed, "toggleLog", "KeyL")).toBe(removed);
  });

  test("기본값으로 되돌리면 옮겨 갔던 기본 키를 되찾고 그 동작에서는 빠진다", () => {
    const moved = moveKey({}, periodActionId("D"), "KeyW");
    const back = resetAction(moved, periodActionId("W"));
    expect(keysOf(back, periodActionId("W"))).toEqual(["KeyW"]);
    expect(keysOf(back, periodActionId("D"))).toEqual(["KeyD"]);
    expect(back).toEqual({});
  });

  test("기본값과 같아진 동작은 바꾼 것에 남지 않는다", () => {
    const removed = removeKey({}, "toggleLog", "KeyL");
    expect(addKey(removed, "toggleLog", "KeyL")).toMatchObject({ kind: "added", hotkeys: {} });
  });

  test("모두 기본값으로", () => {
    expect(resetAllActions()).toEqual({});
  });

  test("어떤 편집 순서로도 한 키는 한 동작에만 있다", () => {
    let o: HotkeyOverrides = {};
    const edits: [string, string][] = [["period:D", "KeyW"], ["tool:trendline", "KeyD"], ["period:W", "KeyT"], ["tool:text", "KeyW"], ["search", "KeyT"]];
    for (const [id, k] of edits) o = moveKey(o, id, k);
    o = resetAction(o, "period:D");
    const all = Object.values(actualKeys(o)).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("저장한 단축키 불러오기", () => {
  test("사용자가 새 기본 키를 다른 동작에 지정해 두었으면 사용자 지정이 남고 새 기본 키 쪽이 비워진다", () => {
    const first = parseHotkeys({ toggleLog: ["Digit4"] });
    expect(first).toEqual({ hotkeys: { "period:10m": [], toggleLog: ["Digit4"] }, clean: true });
    expect(parseHotkeys(first.hotkeys)).toEqual(first);

    const multi = parseHotkeys({ "tool:text": ["Digit2", "Digit6"] });
    expect(multi).toEqual({ hotkeys: { "period:3m": [], "period:30m": [], "tool:text": ["Digit2", "Digit6"] }, clean: true });
    expect(parseHotkeys(multi.hotkeys)).toEqual(multi);

    const customMinutes = parseHotkeys({ "period:10m": ["KeyB"], "period:3m": ["Alt+KeyB"] });
    expect(customMinutes).toEqual({ hotkeys: { "period:3m": ["Alt+KeyB"], "period:10m": ["KeyB"] }, clean: true });
    expect(parseHotkeys(customMinutes.hotkeys)).toEqual(customMinutes);
  });

  test("사용자가 지정한 두 동작이 같은 키로 겹치면 앞쪽 동작에 남고 clean은 false다", () => {
    expect(parseHotkeys({ "period:D": ["KeyB"], "tool:text": ["KeyB", "KeyN"] })).toEqual({
      hotkeys: { "period:D": ["KeyB"], "tool:text": ["KeyN"] },
      clean: false,
    });
  });
});

test.each([
  ["과거 날짜 선택 (Alt+Shift+G)", "과거 날짜 선택"],
  ["종목 검색 (/ 또는 Q)", "종목 검색"],
  ["추세선 (Alt+T / Num +) · 고정", "추세선 · 고정"],
  ["기본 · 작업 화면 펼쳐 보기 (Alt W)", "기본 · 작업 화면 펼쳐 보기"],
  ["단축키 (?)", "단축키"],
  ["닫기 (Esc)", "닫기"],
  ["빨강 (#FF0000)", "빨강 (#FF0000)"],
  ["상승 3 / 전체 5 (60%)", "상승 3 / 전체 5 (60%)"],
  ["활성 차트 종목 가져오기 (삼성전자)", "활성 차트 종목 가져오기 (삼성전자)"],
])("툴팁 문구 %s에서 단축키만 뺀다", (title, shown) => {
  expect(titleWithoutKeys(title)).toBe(shown);
});
