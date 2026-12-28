import { describe, expect, test } from "vitest";
import { actualKeys, DEFAULT_KEYS, HOTKEY_ACTIONS } from "../../lib/hotkeys";
import { changedActions, groupViews, keyPieces, lockedKeyPieces, lockedReason } from "./hotkeysView";

const names = (query: string) => groupViews(DEFAULT_KEYS, query).flatMap((g) => g.shown.map((a) => a.name));
const shownIds = (keys = DEFAULT_KEYS) => groupViews(keys, "").flatMap((g) => g.shown.map((a) => a.id));

describe("단축키 찾기", () => {
  test("비어 있으면 묶음 다섯이 순서대로 모두 나온다", () => {
    expect(groupViews(DEFAULT_KEYS, "").map((g) => g.label)).toEqual(["어디서나", "차트", "그리기", "창과 레이아웃", "목록"]);
  });

  test("Alt+S는 차트 이미지 내려받기만 남긴다", () => {
    expect(names("Alt+S")).toEqual(["차트 이미지 내려받기"]);
  });

  test("키는 + 나 공백으로 적어도 같다", () => {
    expect(names("Alt S")).toEqual(["차트 이미지 내려받기"]);
    expect(names("altg")).toEqual(["바로가기"]);
  });

  test("동작 이름 일부와 공백·대소문자를 가리지 않는다", () => {
    expect(names(" 종목 검 ")).toEqual(["종목 검색"]);
    expect(names("alt + w")).toEqual(["관심종목 창 보이기"]);
  });

  test("맞는 줄이 없으면 묶음도 나오지 않는다", () => {
    expect(groupViews(DEFAULT_KEYS, "zzzz")).toEqual([]);
  });

  test("찾을 때는 키가 없는 동작도 나온다", () => {
    expect(names("분기")).toEqual(["분기"]);
  });
});

describe("키가 없는 동작", () => {
  test("키가 있는 동작과 한 목록에 정해진 순서로 나온다", () => {
    expect(shownIds().toSorted()).toEqual(HOTKEY_ACTIONS.map((a) => a.id).toSorted());
    const period = groupViews(DEFAULT_KEYS, "").find((g) => g.group === "chart")!;
    expect(period.shown).toEqual(HOTKEY_ACTIONS.filter((a) => a.group === "chart"));
    expect(groupViews(DEFAULT_KEYS, "").find((g) => g.group === "window")!.shown.some((a) => (DEFAULT_KEYS[a.id] ?? []).length === 0)).toBe(true);
  });

  test("키를 모두 뺀 동작도 제자리에 남는다", () => {
    expect(shownIds(actualKeys({ search: [] }))).toEqual(shownIds());
  });
});

describe("바꾼 키 목록", () => {
  test("바꾼 동작마다 지금 키와 처음 키를 보인다", () => {
    const overrides = { "period:D": ["KeyD", "KeyQ"], search: [] };
    const list = changedActions(overrides, actualKeys(overrides));
    expect(list.map((c) => [c.action.id, c.now, c.initial])).toEqual([
      ["search", "없음", "/"],
      ["period:D", "D, Q", "D"],
    ]);
  });

  test("바꾼 것이 없으면 비어 있다", () => {
    expect(changedActions({}, DEFAULT_KEYS)).toEqual([]);
  });
});

describe("바꿀 수 없는 이유", () => {
  test("키마다 이유를 달리 말한다", () => {
    expect(lockedReason("Ctrl+Alt+KeyZ")).toContain("되돌리기");
    expect(lockedReason("Ctrl+Shift+KeyC")).toContain("복사");
    expect(lockedReason("Shift+Slash")).toContain("단축키 판");
    expect(lockedReason("Ctrl+KeyW")).toContain("브라우저");
  });
});

describe("키 조각", () => {
  test("조합 키는 보조 키와 글쇠로 나뉘고 숫자패드 글쇠는 한 조각이다", () => {
    expect(keyPieces("KeyD")).toEqual(["D"]);
    expect(keyPieces("Ctrl+KeyK")).toEqual(["Ctrl", "K"]);
    expect(keyPieces("Alt+Shift+NumpadAdd")).toEqual(["Alt", "Shift", "Num +"]);
  });

  test("바꿀 수 없는 키 줄은 · 로 묶음을 + 로 조각을 나눈다", () => {
    expect(lockedKeyPieces("Ctrl+C · Ctrl+V")).toEqual([["Ctrl", "C"], ["Ctrl", "V"]]);
    expect(lockedKeyPieces("방향키")).toEqual([["방향키"]]);
  });
});
