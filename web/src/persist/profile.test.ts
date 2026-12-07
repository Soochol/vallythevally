import { describe, expect, it } from "vitest";
import { MAX_DISPLAY_NAME, NO_PROFILE, normalizeDisplayName, normalizeProviderNickname, parseProfilePrefs, resolveNickname } from "./profile";

const LONG_PROVIDER = "긴네이버닉네임열다섯글자이상임";

describe("normalizeDisplayName", () => {
  it("앞뒤 공백을 자르고 빈 값은 null이다", () => {
    expect(normalizeDisplayName("  수진 ")).toBe("수진");
    expect(normalizeDisplayName("   ")).toBeNull();
  });

  it("제어 문자를 지운다", () => {
    expect(normalizeDisplayName("a\u0000b\u200Bc\n")).toBe("abc");
  });

  it("12자로 자르되 글자를 쪼개지 않는다", () => {
    expect(normalizeDisplayName("가".repeat(20))).toBe("가".repeat(MAX_DISPLAY_NAME));
    expect(Array.from(normalizeDisplayName("😀".repeat(20))!)).toHaveLength(MAX_DISPLAY_NAME);
    expect(normalizeDisplayName("👨‍👩‍👧".repeat(15))).toBe("👨‍👩‍👧".repeat(MAX_DISPLAY_NAME));
  });

  it("ZWJ와 태그 문자를 보존하고 보이지 않는 결합 문자만 있으면 null이다", () => {
    expect(normalizeDisplayName("👨‍👩‍👧 가족")).toBe("👨‍👩‍👧 가족");
    expect(normalizeDisplayName("🏳️‍🌈")).toBe("🏳️‍🌈");
    expect(normalizeDisplayName("🏴󠁧󠁢󠁥󠁮󠁧󠁿")).toBe("🏴󠁧󠁢󠁥󠁮󠁧󠁿");
    expect(normalizeDisplayName("\u200D")).toBeNull();
    expect(normalizeDisplayName("\u{E0067}\u{E007F}")).toBeNull();
    expect(normalizeDisplayName("\u200D\uFE0F")).toBeNull();
    expect(normalizeDisplayName("\uFE0F")).toBeNull();
    expect(normalizeDisplayName("가나다라마바사아자차카타\u{E0067}\u{E007F}")).toBe("가나다라마바사아자차카타");
  });
});

describe("normalizeProviderNickname", () => {
  it("앞뒤 공백과 제어 문자를 지우고 12자를 넘겨도 자르지 않는다", () => {
    expect(Array.from(LONG_PROVIDER).length).toBeGreaterThan(MAX_DISPLAY_NAME);
    expect(normalizeProviderNickname("  별빛  ")).toBe("별빛");
    expect(normalizeProviderNickname("별\u200B빛\u0000")).toBe("별빛");
    expect(normalizeProviderNickname(`  ${LONG_PROVIDER}  `)).toBe(LONG_PROVIDER);
    expect(normalizeProviderNickname("👨‍👩‍👧 가족")).toBe("👨‍👩‍👧 가족");
    expect(normalizeProviderNickname("🏳️‍🌈")).toBe("🏳️‍🌈");
    expect(normalizeProviderNickname("🏴󠁧󠁢󠁥󠁮󠁧󠁿")).toBe("🏴󠁧󠁢󠁥󠁮󠁧󠁿");
    expect(normalizeProviderNickname("\u200D별빛")).toBe("별빛");
    expect(normalizeProviderNickname("\u{E0067}\u{E007F}별빛")).toBe("별빛");
    expect(normalizeProviderNickname("\u200DAlice")).toBe("Alice");
    expect(normalizeProviderNickname("\uFE0F별빛")).toBe("별빛");
  });

  it("비었거나 제어 문자뿐이거나 없으면 null이다", () => {
    expect(normalizeProviderNickname("   ")).toBeNull();
    expect(normalizeProviderNickname("\u200B\u0000\n")).toBeNull();
    expect(normalizeProviderNickname("\u200D")).toBeNull();
    expect(normalizeProviderNickname("\u{E0067}\u{E007F}")).toBeNull();
    expect(normalizeProviderNickname("\u200D\uFE0F")).toBeNull();
    expect(normalizeProviderNickname(null)).toBeNull();
    expect(normalizeProviderNickname(undefined)).toBeNull();
  });
});

describe("resolveNickname", () => {
  it("직접 정한 이름이 우선이고 없으면 정규화한 제공자 닉네임을 쓴다", () => {
    expect(resolveNickname("  수진 ", "별빛")).toBe("수진");
    expect(resolveNickname(null, "  별\u200B빛  ")).toBe("별빛");
    expect(resolveNickname("  \u200B ", ` ${LONG_PROVIDER} `)).toBe(LONG_PROVIDER);
    expect(resolveNickname("   ", " \u200B ")).toBeNull();
    expect(resolveNickname(null, null)).toBeNull();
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
