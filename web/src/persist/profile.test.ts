import { describe, expect, it } from "vitest";
import { normalizeProviderNickname } from "./profile";

const LONG_PROVIDER = "긴네이버닉네임열다섯글자이상임";

describe("normalizeProviderNickname", () => {
  it("앞뒤 공백과 제어 문자를 지우고 12자를 넘겨도 자르지 않는다", () => {
    expect(Array.from(LONG_PROVIDER).length).toBeGreaterThan(12);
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
