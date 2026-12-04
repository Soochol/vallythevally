import { describe, expect, it } from "vitest";
import type { AccountStatus } from "../../api/generated/AccountStatus";
import { avatarMark, initialsOf, SEED_HUES, seedHue } from "./avatarMark";

const signedIn = (accountId: string): AccountStatus => ({
  state: "signed_in",
  provider: "naver",
  accountId,
  signedInAt: 1,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
});

describe("initialsOf", () => {
  it("한글은 첫 글자 1자다", () => {
    expect(initialsOf("수진")).toBe("수");
  });

  it("로마자는 두 단어 첫 글자 또는 앞 2자를 대문자로 쓴다", () => {
    expect(initialsOf("Bless P")).toBe("BP");
    expect(initialsOf("bob")).toBe("BO");
    expect(initialsOf("B")).toBe("B");
  });

  it("이모지는 첫 grapheme 1개다", () => {
    expect(initialsOf("👨‍👩‍👧 가족")).toBe("👨‍👩‍👧");
  });

  it("비었거나 공백뿐이면 null이다", () => {
    expect(initialsOf(null)).toBeNull();
    expect(initialsOf("   ")).toBeNull();
  });
});

describe("seedHue", () => {
  it("같은 계정 번호는 같은 색이다", () => {
    expect(seedHue("3f9a12c0aa")).toBe(seedHue("3f9a12c0aa"));
  });

  it("여러 계정이 8색에 고루 퍼진다", () => {
    const used = new Set(Array.from({ length: 400 }, (_, i) => seedHue(`account-${i}`)));
    expect(used.size).toBe(SEED_HUES.length);
  });
});

describe("avatarMark", () => {
  it("local_only는 local이다", () => {
    expect(avatarMark({ state: "local_only" }, null)).toEqual({ kind: "local" });
  });

  it("signed_out과 미확인은 표식이 없다", () => {
    expect(avatarMark({ state: "signed_out" }, null)).toBeNull();
    expect(avatarMark(null, null)).toBeNull();
  });

  it("이름이 없으면 seed, 있으면 initials다", () => {
    expect(avatarMark(signedIn("abc"), null)).toMatchObject({ kind: "seed", provider: "naver" });
    expect(avatarMark(signedIn("abc"), "수진")).toMatchObject({ kind: "initials", text: "수" });
  });
});
