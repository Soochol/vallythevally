import { describe, expect, it } from "vitest";
import { MAX_DISPLAY_NAME, normalizeDisplayName } from "../../persist/profile";
import { NO_NICKNAME_TEXT, nicknameDraftToSave, nicknameView } from "./nicknameView";

const LONG_PROVIDER = "긴네이버닉네임열다섯글자이상임";

describe("nicknameView", () => {
  it("로그인 제공자 닉네임만 있으면 그 닉네임과 바꾸기를 보이고 보조 줄은 없다", () => {
    expect(Array.from(LONG_PROVIDER).length).toBeGreaterThan(MAX_DISPLAY_NAME);
    expect(nicknameView({ provider: "naver", customName: null, providerNickname: "별빛" })).toEqual({
      kind: "provider",
      display: "별빛",
      actionLabel: "바꾸기",
      initialDraft: "별빛",
      providerNote: null,
      hasStoredCustom: false,
    });
    const longProvider = nicknameView({ provider: "naver", customName: null, providerNickname: `  ${LONG_PROVIDER}  ` });
    expect(longProvider).toEqual({
      kind: "provider",
      display: LONG_PROVIDER,
      actionLabel: "바꾸기",
      initialDraft: LONG_PROVIDER,
      providerNote: null,
      hasStoredCustom: false,
    });
    expect(nicknameView({ provider: "naver", customName: null, providerNickname: "별\u200B빛\u0000" })).toEqual({
      kind: "provider",
      display: "별빛",
      actionLabel: "바꾸기",
      initialDraft: "별빛",
      providerNote: null,
      hasStoredCustom: false,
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

  it("직접 정한 이름과 제공자 닉네임이 다르면 제공자별 보조 줄과 되돌리기를 보인다", () => {
    expect(nicknameView({ provider: "naver", customName: "수진", providerNickname: "별빛" })).toEqual({
      kind: "custom_over_provider",
      display: "수진",
      actionLabel: "바꾸기",
      initialDraft: "수진",
      providerNote: { nickname: "별빛", text: "네이버 닉네임: 별빛", revertLabel: "되돌리기" },
    });
    expect(nicknameView({ provider: "google", customName: "수진", providerNickname: "Jane" })).toEqual({
      kind: "custom_over_provider",
      display: "수진",
      actionLabel: "바꾸기",
      initialDraft: "수진",
      providerNote: { nickname: "Jane", text: "Google 닉네임: Jane", revertLabel: "되돌리기" },
    });
  });

  it("직접 정한 이름과 제공자 닉네임이 같으면 중복 보조 줄 없이 제공자 상태로 보이고 저장된 커스텀 존재를 기억한다", () => {
    expect(nicknameView({ provider: "naver", customName: "별빛", providerNickname: "별빛" })).toEqual({
      kind: "provider",
      display: "별빛",
      actionLabel: "바꾸기",
      initialDraft: "별빛",
      providerNote: null,
      hasStoredCustom: true,
    });
    expect(nicknameView({ provider: "naver", customName: " 별빛 ", providerNickname: "별\u200B빛" })).toEqual({
      kind: "provider",
      display: "별빛",
      actionLabel: "바꾸기",
      initialDraft: "별빛",
      providerNote: null,
      hasStoredCustom: true,
    });
  });

  it("둘 다 없거나 공백·제어 문자뿐이면 닉네임 없음과 정하기를 보인다", () => {
    const empty = {
      kind: "empty",
      display: NO_NICKNAME_TEXT,
      actionLabel: "정하기",
      initialDraft: "",
      providerNote: null,
    };
    expect(nicknameView({ provider: "naver", customName: null, providerNickname: null })).toEqual(empty);
    expect(nicknameView({ provider: "google", customName: "   ", providerNickname: "  " })).toEqual(empty);
    expect(nicknameView({ provider: "naver", customName: "\u200B", providerNickname: " \u200B\u0000 " })).toEqual(empty);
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
  it("제공자 닉네임 상태에서 초안을 바꾸지 않고 저장하면 저장하지 않고, 12자 초과는 잘라 저장하지 않고 거절한다", () => {
    const view = nicknameView({ provider: "naver", customName: null, providerNickname: "별빛" });
    expect(nicknameDraftToSave(view, "별빛")).toEqual({ kind: "noop" });
    expect(nicknameDraftToSave(view, "  별빛  ")).toEqual({ kind: "noop" });
    expect(nicknameDraftToSave(view, "수진")).toEqual({ kind: "save", raw: "수진" });
    expect(nicknameDraftToSave(view, "")).toEqual({ kind: "noop" });

    const longView = nicknameView({ provider: "naver", customName: null, providerNickname: LONG_PROVIDER });
    expect(nicknameDraftToSave(longView, `  ${LONG_PROVIDER}  `)).toEqual({ kind: "noop" });
    expect(nicknameDraftToSave(longView, LONG_PROVIDER.slice(0, -1))).toEqual({ kind: "too_long", length: 14, max: MAX_DISPLAY_NAME });
    expect(nicknameDraftToSave(longView, "수진")).toEqual({ kind: "save", raw: "수진" });

    const twelveProvider = "가나다라마바사아자차카타";
    const twelveView = nicknameView({ provider: "naver", customName: null, providerNickname: twelveProvider });
    expect(nicknameDraftToSave(twelveView, `${twelveProvider}123`)).toEqual({ kind: "too_long", length: 15, max: MAX_DISPLAY_NAME });
  });

  it("저장된 displayName이 제공자 닉네임과 같은 상태에서는 같은 값 저장 시 빈 값으로 정리한다", () => {
    const sameAsProvider = nicknameView({ provider: "naver", customName: "별빛", providerNickname: "별빛" });
    expect(nicknameDraftToSave(sameAsProvider, "별빛")).toEqual({ kind: "save", raw: "" });
    expect(nicknameDraftToSave(sameAsProvider, "  별빛  ")).toEqual({ kind: "save", raw: "" });
    expect(nicknameDraftToSave(sameAsProvider, "")).toEqual({ kind: "save", raw: "" });
  });

  it("덮어쓴 상태에서 제공자 닉네임과 같은 값을 저장하면 직접 정한 이름을 지운다", () => {
    const overProvider = nicknameView({ provider: "naver", customName: "수진", providerNickname: "별빛" });
    expect(nicknameDraftToSave(overProvider, "별빛")).toEqual({ kind: "save", raw: "" });
    expect(nicknameDraftToSave(overProvider, "  별빛\u200B  ")).toEqual({ kind: "save", raw: "" });
    expect(nicknameDraftToSave(overProvider, "민수")).toEqual({ kind: "save", raw: "민수" });
    expect(nicknameDraftToSave(overProvider, "")).toEqual({ kind: "save", raw: "" });

    const overLongProvider = nicknameView({ provider: "naver", customName: "수진", providerNickname: LONG_PROVIDER });
    expect(nicknameDraftToSave(overLongProvider, `  ${LONG_PROVIDER}  `)).toEqual({ kind: "save", raw: "" });
  });

  it("직접 정한 이름이나 빈 상태에서는 입력한 초안을 저장하고 복합 이모지도 grapheme 단위로 센다", () => {
    const empty = nicknameView({ provider: "google", customName: null, providerNickname: null });
    expect(nicknameDraftToSave(empty, "수진")).toEqual({ kind: "save", raw: "수진" });
    expect(nicknameDraftToSave(empty, "👨‍👩‍👧".repeat(12))).toEqual({ kind: "save", raw: "👨‍👩‍👧".repeat(12) });
    expect(nicknameDraftToSave(empty, "👨‍👩‍👧".repeat(13))).toEqual({ kind: "too_long", length: 13, max: MAX_DISPLAY_NAME });

    const custom = nicknameView({ provider: "google", customName: "수진", providerNickname: null });
    expect(nicknameDraftToSave(custom, "")).toEqual({ kind: "save", raw: "" });
    expect(nicknameDraftToSave(custom, "수진")).toEqual({ kind: "noop" });
  });
});
