import { expect, test } from "vitest";
import { actualKeys, DEFAULT_KEYS, HOTKEY_ACTIONS } from "../../lib/hotkeys";
import { placeTip } from "./placeTip";
import { spokenTip, TIP_ACTIONS, tipOf, TIPS } from "./tips";
import { isAlternating, onlyNumbersChanged, swappedPair } from "./watchMoments";

const said = (id: Parameters<typeof tipOf>[0], keys = DEFAULT_KEYS) => spokenTip(tipOf(id), keys)?.map((word) => word.text).join(" ") ?? null;

test("도움말이 가리키는 동작은 모두 단축키 목록에 있고 기본 키로 모두 말할 수 있다", () => {
  const known = new Set(HOTKEY_ACTIONS.map((action) => action.id));
  expect([...TIP_ACTIONS.keys()].filter((id) => !known.has(id))).toEqual([]);
  expect(TIPS.filter((tip) => spokenTip(tip, DEFAULT_KEYS) === null)).toEqual([]);
  expect(said("minute-keys")).toBe("분봉은 숫자 키로 바로 바꿉니다 1 2 3");
});

test("바꾼 키를 말하고 키를 없앴으면 말하지 않는다", () => {
  expect(said("search-key", actualKeys({ search: ["KeyN"] }))).toBe("N 누르면 바로 열립니다");
  expect(said("search-key", actualKeys({ search: [] }))).toBeNull();
});

test("아래에 자리가 없으면 위에, 가리면 안 되는 칸이 막으면 옆에, 모두 막히면 두지 않는다", () => {
  const view = { w: 1000, h: 600 };
  const size = { w: 300, h: 42 };
  const anchor = { left: 400, top: 200, right: 440, bottom: 230 };
  expect(placeTip(anchor, size, view, [])).toMatchObject({ from: "below", top: 240, left: 400 });
  expect(placeTip({ ...anchor, top: 560, bottom: 590 }, size, view, [])).toMatchObject({ from: "above" });
  expect(placeTip(anchor, size, view, [{ left: 380, top: 0, right: 420, bottom: 190 }, { left: 380, top: 235, right: 420, bottom: 600 }])).toMatchObject({ from: "beside", left: 450 });
  expect(placeTip(anchor, size, view, [{ left: 0, top: 0, right: 1000, bottom: 600 }])).toBeNull();
});

test("숫자만 바뀐 것, 번갈아 본 것, 자리를 맞바꾼 것을 가린다", () => {
  expect(onlyNumbersChanged([{ id: "a", length: 5 }], [{ id: "a", length: 20 }])).toBe(true);
  expect(onlyNumbersChanged([{ id: "a", length: 5 }], [{ id: "b", length: 5 }])).toBe(false);
  expect(onlyNumbersChanged([1], [1])).toBe(false);
  expect(isAlternating(["A", "B", "A", "B"])).toBe(true);
  expect(isAlternating(["A", "B", "C", "B"])).toBe(false);
  expect(swappedPair({ a: { x: 0 }, b: { x: 1 } }, { a: { x: 1 }, b: { x: 0 } })).toBe(true);
  expect(swappedPair({ a: { x: 0 }, b: { x: 1 } }, { a: { x: 2 }, b: { x: 1 } })).toBe(false);
});
