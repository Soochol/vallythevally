import { describe, expect, it } from "vitest";
import { NO_NICKNAME_TEXT, nicknameView } from "./nicknameView";
import { checkNickname, COMMUNITY_NICKNAME_MAX } from "./saveNickname";

describe("nicknameView", () => {
  it("정한 닉네임이 있으면 그 이름과 바꾸기를 보인다", () => {
    expect(nicknameView("schu")).toEqual({ display: "schu", actionLabel: "바꾸기", initialDraft: "schu" });
  });

  it("정한 닉네임이 없으면 닉네임 없음과 정하기를 보이고 입력은 비어 있다", () => {
    expect(nicknameView(null)).toEqual({ display: NO_NICKNAME_TEXT, actionLabel: "정하기", initialDraft: "" });
  });
});

describe("checkNickname", () => {
  it("앞뒤 공백과 제어 문자를 지운 이름을 저장한다", () => {
    expect(checkNickname("  별\u200B빛\u0000 ")).toEqual({ kind: "ok", name: "별빛" });
  });

  it("비었거나 보이지 않는 글자뿐이면 거절한다", () => {
    for (const raw of ["", "   ", "\u200B\u0000", "\u200D\uFE0F"]) {
      expect(checkNickname(raw)).toEqual({ kind: "refused", message: "닉네임을 입력하세요" });
    }
  });

  it("12자까지는 받고 13자부터는 지금 길이를 알리며 거절한다", () => {
    expect(COMMUNITY_NICKNAME_MAX).toBe(12);
    expect(checkNickname("가".repeat(12))).toEqual({ kind: "ok", name: "가".repeat(12) });
    expect(checkNickname("가".repeat(13))).toEqual({ kind: "refused", message: "닉네임은 최대 12자까지입니다 (현재 13자)" });
  });

  it("길이는 서버처럼 코드 포인트로 센다", () => {
    expect(checkNickname("😀".repeat(12)).kind).toBe("ok");
    expect(checkNickname("😀".repeat(13)).kind).toBe("refused");
    expect(checkNickname("👨‍👩‍👧".repeat(3))).toEqual({ kind: "refused", message: "닉네임은 최대 12자까지입니다 (현재 15자)" });
  });
});
