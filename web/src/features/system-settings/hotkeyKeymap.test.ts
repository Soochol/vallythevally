import { describe, expect, test } from "vitest";
import { actualKeys, DEFAULT_KEYS, HOTKEY_ACTIONS, parseKey } from "../../lib/hotkeys";
import { capAfterMove, capName, capStateOf, comboKeyString, FIRST_CAP_ID, KEYBOARD_COLUMNS, KEYBOARD_ROWS, keymapOf, type Modifiers, type ModifierName, NO_MODIFIERS } from "./hotkeyKeymap";

const modifiersOf = (names: readonly ModifierName[]): Modifiers => ({ ...NO_MODIFIERS, ...Object.fromEntries(names.map((n) => [n, true])) });
const shift = modifiersOf(["Shift"]);
const alt = modifiersOf(["Alt"]);

describe("키보드 배열표", () => {
  test("글쇠 code가 겹치지 않고 모두 키 문자열로 읽힌다", () => {
    const codes = KEYBOARD_ROWS.flat().flatMap((cell) => (cell.type === "key" ? [cell.code] : []));
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(parseKey(code)).not.toBeNull();
  });

  test("한 줄의 폭이 그림 폭을 넘지 않는다", () => {
    for (const row of KEYBOARD_ROWS) expect(row.reduce((sum, cell) => sum + cell.span, 0)).toBeLessThanOrEqual(KEYBOARD_COLUMNS);
  });
});

describe("조합에 걸린 키", () => {
  test("아무것도 누르지 않으면 한 번에 누르는 키만 센다", () => {
    const view = keymapOf(DEFAULT_KEYS, NO_MODIFIERS);
    const expected = HOTKEY_ACTIONS.flatMap((a) => a.defaults).filter((k) => !/^(Ctrl|Alt|Shift)\+/.test(k)).length;
    expect(view.boundCount).toBe(expected);
    expect(view.actionByCode.get("Digit4")?.id).toBe("period:10m");
    expect(view.actionByCode.get("KeyD")?.id).toBe("period:D");
    expect(view.actionByCode.has("KeyQ")).toBe(false);
  });

  test("Shift나 Alt를 더하면 그 조합에 걸린 키로 바뀐다", () => {
    expect(keymapOf(DEFAULT_KEYS, shift).actionByCode.has("Digit1")).toBe(false);
    expect(keymapOf(DEFAULT_KEYS, shift).actionByCode.get("KeyG")?.id).toBe("magnetStrength");
    expect(keymapOf(DEFAULT_KEYS, alt).actionByCode.get("KeyW")?.id).toBe("showWatchlist");
    expect(keymapOf(DEFAULT_KEYS, alt).actionByCode.has("KeyD")).toBe(false);
  });

  test("키를 바꾸면 그림에 걸린 키도 바뀐다", () => {
    const keys = actualKeys({ "period:D": ["KeyQ"] });
    const view = keymapOf(keys, NO_MODIFIERS);
    expect(view.actionByCode.get("KeyQ")?.id).toBe("period:D");
    expect(view.actionByCode.has("KeyD")).toBe(false);
  });

  test("그림에 없는 키는 따로 모은다", () => {
    const keys = actualKeys({ "period:1m": ["Digit1", "Home"], "period:3m": ["Alt+Numpad7"] });
    expect(keymapOf(keys, NO_MODIFIERS).offPicture.map((o) => [o.key, o.action.id])).toEqual([["Home", "period:1m"], ["Backquote", "overview"], ["Delete", "watchRemove"]]);
    expect(keymapOf(keys, alt).offPicture.map((o) => o.key)).toEqual(["Alt+Numpad7", "Alt+ArrowUp", "Alt+ArrowDown", "Alt+Home"]);
    expect(keymapOf(DEFAULT_KEYS, NO_MODIFIERS).offPicture.map((o) => o.key)).toEqual(["Backquote", "Delete"]);
  });
});

describe("키 이름과 상태", () => {
  test("걸린 키는 동작 이름을, 빈 키는 빈 키를, 브라우저 키는 바꿀 수 없다고 말한다", () => {
    const view = keymapOf(DEFAULT_KEYS, NO_MODIFIERS);
    expect(capName(view, "KeyD", NO_MODIFIERS)).toBe("D 일");
    expect(capName(view, "KeyQ", NO_MODIFIERS)).toBe("Q 빈 키");
    const ctrl = modifiersOf(["Ctrl"]);
    expect(capStateOf(keymapOf(DEFAULT_KEYS, ctrl), "KeyW", ctrl).kind).toBe("locked");
    expect(capName(keymapOf(DEFAULT_KEYS, alt), "KeyW", alt)).toBe("Alt+W 관심종목 창 보이기");
  });

  test("조합 문자열은 Ctrl Alt Shift 순서다", () => {
    expect(comboKeyString("KeyG", modifiersOf(["Shift", "Alt"]))).toBe("Alt+Shift+KeyG");
  });
});

describe("방향키 이동", () => {
  test("같은 줄에서는 옆 글쇠로, 끝에서는 멈춘다", () => {
    expect(capAfterMove("Digit1", "ArrowRight")).toBe("Digit2");
    expect(capAfterMove(FIRST_CAP_ID, "ArrowLeft")).toBe(FIRST_CAP_ID);
    expect(capAfterMove("Digit5", "End")).toBe("Equal");
    expect(capAfterMove("Digit5", "Home")).toBe("Digit1");
  });

  test("위아래는 가장 가까운 글쇠로 옮기고 첫 줄 위와 끝 줄 아래에서는 머문다", () => {
    expect(capAfterMove("KeyQ", "ArrowDown")).toBe("KeyA");
    expect(capAfterMove("KeyQ", "ArrowUp")).toBe("Digit1");
    expect(capAfterMove("Digit1", "ArrowUp")).toBe("Digit1");
    expect(capAfterMove("Space", "ArrowDown")).toBe("Space");
    expect(capAfterMove("KeyZ", "ArrowLeft")).toBe("mod:Shift");
  });
});