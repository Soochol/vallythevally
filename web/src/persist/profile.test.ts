import { describe, expect, it } from "vitest";
import { MAX_DISPLAY_NAME, NO_PROFILE, normalizeDisplayName, parseProfilePrefs } from "./profile";

describe("normalizeDisplayName", () => {
  it("앞뒤 공백을 자르고 빈 값은 null이다", () => {
    expect(normalizeDisplayName("  수진 ")).toBe("수진");
    expect(normalizeDisplayName("   ")).toBeNull();
  });

  it("제어 문자를 지운다", () => {
    expect(normalizeDisplayName("a\u0000b​c\n")).toBe("abc");
  });

  it("12자로 자르되 글자를 쪼개지 않는다", () => {
    expect(normalizeDisplayName("가".repeat(20))).toBe("가".repeat(MAX_DISPLAY_NAME));
    expect(Array.from(normalizeDisplayName("😀".repeat(20))!)).toHaveLength(MAX_DISPLAY_NAME);
  });
});

describe("parseProfilePrefs", () => {
  it("없거나 틀린 값은 이름 없음으로 읽는다", () => {
    expect(parseProfilePrefs(undefined)).toBe(NO_PROFILE);
    expect(parseProfilePrefs([])).toBe(NO_PROFILE);
    expect(parseProfilePrefs({ displayName: 3 })).toBe(NO_PROFILE);
  });

  it("저장된 이름을 정규화해 읽는다", () => {
    expect(parseProfilePrefs({ displayName: " 수진 " })).toEqual({ displayName: "수진" });
  });
});
