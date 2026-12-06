import { describe, expect, it } from "vitest";
import { normalizeDisplayName } from "../../persist/profile";
import { NO_NICKNAME_TEXT, nicknameDraftToSave, nicknameView } from "./nicknameView";

describe("nicknameView", () => {
  it("로그인 제공자 닉네임만 있으면 그 닉네임과 바꾸기를 보이고 보조 줄은 없다", () => {
    expect(nicknameView({ provider: "naver", customName: null, providerNickname: "별빛" })).toEqual({
      kind: "provider",
      display: "별빛",
      actionLabel: "바꾸기",
      initialDraft: "별빛",
      providerNote: null,
    });
    const longProvider = nicknameView({ provider: "naver", customName: null, providerNickname: "  긴네이버닉네임열다섯글자  " });
    expect(longProvider).toEqual({
      kind: "provider",
      display: "긴네이버닉네임열다섯글자",
      actionLabel: "바꾸기",
      initialDraft: "긴네이버닉네임열다섯글자",
      providerNote: null,
    });
  });

  it("직접 정한 이름만 있으면 그 이름과 바꾸기를 보이고 보조 줄은 없다", () => {
    expect(nicknameView({ provider: "google", customName: "수진", providerNickname: null })).toEqual({
      kind: "custom",
      display: "수진",
      actionLabel: "바꾸기",
      initialDraft: "수진",
      providerNote: null,
    });
  });

  it("직접 정한 이름과 제공자 닉네임이 둘 다 있으면 제공자별 보조 줄과 되돌리기를 보인다", () => {
    expect(nicknameView({ provider: "naver", customName: "수진", providerNickname: "별빛" })).toEqual({
      kind: "custom_over_provider",
      display: "수진",
      actionLabel: "바꾸기",
      initialDraft: "수진",
      providerNote: { text: "네이버 닉네임: 별빛", revertLabel: "되돌리기" },
    });
    expect(nicknameView({ provider: "google", customName: "수진", providerNickname: "Jane" })).toEqual({
      kind: "custom_over_provider",
      display: "수진",
      actionLabel: "바꾸기",
      initialDraft: "수진",
      providerNote: { text: "Google 닉네임: Jane", revertLabel: "되돌리기" },
    });
  });

  it("둘 다 없거나 공백뿐이면 닉네임 없음과 정하기를 보인다", () => {
    const empty = {
      kind: "empty",
      display: NO_NICKNAME_TEXT,
      actionLabel: "정하기",
      initialDraft: "",
      providerNote: null,
    };
    expect(nicknameView({ provider: "naver", customName: null, providerNickname: null })).toEqual(empty);
    expect(nicknameView({ provider: "google", customName: "   ", providerNickname: "  " })).toEqual(empty);
  });

  it("빈 값 저장으로 직접 정한 이름을 지우면 제공자 닉네임이나 빈 상태로 되돌아간다", () => {
    expect(normalizeDisplayName("")).toBeNull();
    expect(normalizeDisplayName("   ")).toBeNull();
    const revertedToProvider = nicknameView({ provider: "naver", customName: normalizeDisplayName(""), providerNickname: "별빛" });
    expect(revertedToProvider.kind).toBe("provider");
    expect(revertedToProvider.display).toBe("별빛");
    expect(revertedToProvider.providerNote).toBeNull();

    const revertedToEmpty = nicknameView({ provider: "google", customName: normalizeDisplayName("   "), providerNickname: null });
    expect(revertedToEmpty.kind).toBe("empty");
    expect(revertedToEmpty.display).toBe(NO_NICKNAME_TEXT);
    expect(revertedToEmpty.actionLabel).toBe("정하기");
  });
});

describe("nicknameDraftToSave", () => {
  it("제공자 닉네임 상태에서 초안을 바꾸지 않고 저장하면 저장하지 않는다", () => {
    const view = nicknameView({ provider: "naver", customName: null, providerNickname: "별빛" });
    expect(nicknameDraftToSave(view, "별빛")).toEqual({ changed: false });
    expect(nicknameDraftToSave(view, "  별빛  ")).toEqual({ changed: false });
    expect(nicknameDraftToSave(view, "수진")).toEqual({ changed: true, raw: "수진" });
    expect(nicknameDraftToSave(view, "")).toEqual({ changed: true, raw: "" });
  });

  it("직접 정한 이름이나 빈 상태에서는 입력한 초안을 저장한다", () => {
    const empty = nicknameView({ provider: "google", customName: null, providerNickname: null });
    expect(nicknameDraftToSave(empty, "수진")).toEqual({ changed: true, raw: "수진" });

    const custom = nicknameView({ provider: "google", customName: "수진", providerNickname: null });
    expect(nicknameDraftToSave(custom, "")).toEqual({ changed: true, raw: "" });

    const overProvider = nicknameView({ provider: "naver", customName: "수진", providerNickname: "별빛" });
    expect(nicknameDraftToSave(overProvider, "")).toEqual({ changed: true, raw: "" });
  });
});
