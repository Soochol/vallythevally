import { describe, expect, test } from "vitest";
import { actualKeys, DEFAULT_KEYS } from "../../lib/hotkeys";
import { changedActions, groupViews, keylessCount, keyPieces, lockedKeyPieces, lockedReason, NO_FOLD_STATE } from "./hotkeysView";

const names = (query: string) => groupViews(DEFAULT_KEYS, query).flatMap((g) => g.shown.map((a) => a.name));
const shownIds = (keys = DEFAULT_KEYS, fold = NO_FOLD_STATE, group = "period") =>
  groupViews(keys, "", fold)
    .find((g) => g.group === group)!
    .shown.map((a) => a.id);

describe("단축키 찾기", () => {
  test("비어 있으면 묶음 여섯이 순서대로 모두 나온다", () => {
    expect(groupViews(DEFAULT_KEYS, "").map((g) => g.label)).toEqual(["일반", "봉 주기", "차트", "관심종목", "드로잉", "드로잉 도구"]);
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

  test("찾을 때는 키가 없는 동작도 나오고 접는 단추는 없다", () => {
    expect(names("분기")).toEqual(["분기"]);
    expect(groupViews(DEFAULT_KEYS, "분").every((g) => !g.foldable)).toBe(true);
  });
});

describe("키가 없는 동작 접기", () => {
  test("처음에는 키가 있는 동작만 보이고 없는 수를 센다", () => {
    const period = groupViews(DEFAULT_KEYS, "").find((g) => g.group === "period")!;
    expect(period.shown.every((a) => (DEFAULT_KEYS[a.id] ?? []).length > 0)).toBe(true);
    expect(shownIds()).toContain("period:10m");
    expect(period.hiddenKeyless).toBe(keylessCount(DEFAULT_KEYS, "period"));
    expect(period.hiddenKeyless).toBeGreaterThan(0);
    expect(period.foldable).toBe(true);
  });

  test("펼치면 모두 보이고 접는 단추는 그대로 남는다", () => {
    const opened = { opened: new Set(["period" as const]), pinned: new Set<string>() };
    const period = groupViews(DEFAULT_KEYS, "", opened).find((g) => g.group === "period")!;
    expect(period.hiddenKeyless).toBe(0);
    expect(period.foldable).toBe(true);
    expect(shownIds(DEFAULT_KEYS, opened)).toContain("period:Q");
  });

  test("고정한 줄은 접힌 채로도 키가 없어도 보인다", () => {
    const pinned = { opened: new Set<never>(), pinned: new Set(["period:Q"]) };
    expect(shownIds(DEFAULT_KEYS, pinned)).toContain("period:Q");
    expect(shownIds()).not.toContain("period:Q");
  });

  test("키를 모두 뺀 동작은 고정하지 않으면 접힌다", () => {
    const stripped = actualKeys({ search: [] });
    expect(shownIds(stripped, NO_FOLD_STATE, "general")).not.toContain("search");
    expect(shownIds(stripped, { opened: new Set(), pinned: new Set(["search"]) }, "general")).toContain("search");
  });

  test("접을 것이 없는 묶음에는 단추가 없다", () => {
    const keys = actualKeys(Object.fromEntries(groupViews(DEFAULT_KEYS, "").find((g) => g.group === "general")!.shown.map((a) => [a.id, a.defaults])));
    expect(groupViews(keys, "").find((g) => g.group === "general")!.foldable).toBe(false);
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
    expect(lockedReason("Shift+Slash")).toContain("도움말");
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
