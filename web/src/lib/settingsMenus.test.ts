import { describe, expect, test } from "vitest";
import { groupedMenus, menuAfterKey, visibleMenus } from "./settingsMenus";

describe("세로 탭 키보드", () => {
  test("↑↓는 준비 중인 메뉴를 건너뛰고 끝에서 멈춘다", () => {
    expect(menuAfterKey("general", "ArrowDown")).toBe("sounds");
    expect(menuAfterKey("sounds", "ArrowDown")).toBe("hotkeys");
    expect(menuAfterKey("hotkeys", "ArrowDown")).toBe("kiwoom");
    expect(menuAfterKey("kiwoom", "ArrowDown")).toBe("data");
    expect(menuAfterKey("data", "ArrowDown")).toBe("about");
    expect(menuAfterKey("about", "ArrowDown")).toBe("about");
    expect(menuAfterKey("about", "ArrowUp")).toBe("data");
    expect(menuAfterKey("general", "ArrowUp")).toBe("general");
  });

  test("Home과 End는 처음과 끝으로 간다", () => {
    expect(menuAfterKey("data", "Home")).toBe("general");
    expect(menuAfterKey("data", "End")).toBe("about");
  });

  test("다른 키는 처리하지 않는다", () => {
    expect(menuAfterKey("data", "ArrowRight")).toBeNull();
    expect(menuAfterKey("data", "Enter")).toBeNull();
  });

  test("시세 수신 현황판은 권한이 허용일 때만 메뉴에 들고 키보드 이동에 낀다", () => {
    expect(visibleMenus(false).map((m) => m.id)).not.toContain("collector");
    expect(visibleMenus(true).map((m) => m.id)).toContain("collector");
    expect(menuAfterKey("data", "ArrowDown")).toBe("about");
    expect(menuAfterKey("data", "ArrowDown", visibleMenus(true))).toBe("collector");
    expect(menuAfterKey("collector", "ArrowDown", visibleMenus(true))).toBe("about");
    expect(menuAfterKey("about", "ArrowUp", visibleMenus(true))).toBe("collector");
  });
});

describe("메뉴 묶음", () => {
  test("쓰기 편하게, 내 계정, 자료 순으로 묶이고 준비 중인 메뉴는 쓰기 편하게에 든다", () => {
    expect(groupedMenus(visibleMenus(true)).map((entry) => [entry.group, entry.menus.map((m) => m.id)])).toEqual([
      ["쓰기 편하게", ["general", "sounds", "hotkeys", "telegram"]],
      ["내 계정", ["kiwoom"]],
      ["자료", ["data", "collector", "about"]],
    ]);
  });

  test("시세 수신 현황판이 빠지면 그 묶음에서만 빠진다", () => {
    expect(groupedMenus(visibleMenus(false)).flatMap((entry) => entry.menus.map((m) => m.id))).not.toContain("collector");
  });
});
