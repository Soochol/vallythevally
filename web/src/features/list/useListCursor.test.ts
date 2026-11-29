import { describe, expect, test } from "vitest";
import { stepListCursor } from "./useListCursor";

const ITEMS = [{ code: "005930" }, { code: "000660" }, { code: "035420" }] as const;
const keyOf = (item: { code: string }) => item.code;

describe("stepListCursor", () => {
  test("빈 목록에서는 어느 동작도 이동하지 않는다", () => {
    expect(stepListCursor([], null, keyOf, "down")).toBeNull();
    expect(stepListCursor([], null, keyOf, "up")).toBeNull();
    expect(stepListCursor([], null, keyOf, "home")).toBeNull();
    expect(stepListCursor([], null, keyOf, "end")).toBeNull();
  });

  test("커서가 없을 때 아래 화살표는 첫 줄, 위 화살표는 마지막 줄을 고른다", () => {
    expect(stepListCursor(ITEMS, null, keyOf, "down")).toBe("005930");
    expect(stepListCursor(ITEMS, null, keyOf, "up")).toBe("035420");
  });

  test("위아래 화살표는 끝에서 멈추고 같은 자리면 null을 돌려준다", () => {
    expect(stepListCursor(ITEMS, "005930", keyOf, "down")).toBe("000660");
    expect(stepListCursor(ITEMS, "035420", keyOf, "down")).toBeNull();
    expect(stepListCursor(ITEMS, "000660", keyOf, "up")).toBe("005930");
    expect(stepListCursor(ITEMS, "005930", keyOf, "up")).toBeNull();
  });

  test("Home과 End는 첫 줄과 마지막 줄로 이동한다", () => {
    expect(stepListCursor(ITEMS, "035420", keyOf, "home")).toBe("005930");
    expect(stepListCursor(ITEMS, "005930", keyOf, "home")).toBeNull();
    expect(stepListCursor(ITEMS, "005930", keyOf, "end")).toBe("035420");
    expect(stepListCursor(ITEMS, "035420", keyOf, "end")).toBeNull();
  });
});
