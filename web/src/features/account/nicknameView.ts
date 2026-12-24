import type { AccountProvider } from "../../api/accountTypes";
import { graphemeCount, MAX_DISPLAY_NAME, normalizeDisplayName, normalizeProviderNickname } from "../../persist/profile";

export const NO_NICKNAME_TEXT = "닉네임 없음";

const NICKNAME_SOURCE: Readonly<Record<AccountProvider, string>> = { google: "Google", naver: "네이버", email: "가입한 계정" };

export interface NicknameInput {
  provider: AccountProvider;
  customName: string | null;
  providerNickname: string | null;
}

export type NicknameView =
  | { kind: "empty"; display: typeof NO_NICKNAME_TEXT; actionLabel: "정하기"; initialDraft: ""; providerNote: null }
  | { kind: "provider"; display: string; actionLabel: "바꾸기"; initialDraft: string; providerNote: null; hasStoredCustom: boolean }
  | { kind: "custom"; display: string; actionLabel: "바꾸기"; initialDraft: string; providerNote: null }
  | {
      kind: "custom_over_provider";
      display: string;
      actionLabel: "바꾸기";
      initialDraft: string;
      providerNote: { nickname: string; text: string; revertLabel: "되돌리기" };
    };

export type NicknameSaveDecision =
  | { kind: "noop" }
  | { kind: "save"; raw: string }
  | { kind: "too_long"; length: number; max: typeof MAX_DISPLAY_NAME };

export function nicknameView({ provider, customName, providerNickname }: NicknameInput): NicknameView {
  const custom = customName === null ? null : normalizeDisplayName(customName);
  const providerNick = normalizeProviderNickname(providerNickname);
  if (custom !== null && providerNick !== null && custom !== providerNick) {
    return {
      kind: "custom_over_provider",
      display: custom,
      actionLabel: "바꾸기",
      initialDraft: custom,
      providerNote: { nickname: providerNick, text: `${NICKNAME_SOURCE[provider]} 닉네임: ${providerNick}`, revertLabel: "되돌리기" },
    };
  }
  if (custom !== null && providerNick === null) {
    return { kind: "custom", display: custom, actionLabel: "바꾸기", initialDraft: custom, providerNote: null };
  }
  if (providerNick !== null) {
    return {
      kind: "provider",
      display: providerNick,
      actionLabel: "바꾸기",
      initialDraft: providerNick,
      providerNote: null,
      hasStoredCustom: custom !== null,
    };
  }
  return { kind: "empty", display: NO_NICKNAME_TEXT, actionLabel: "정하기", initialDraft: "", providerNote: null };
}

export function nicknameDraftToSave(view: NicknameView, draft: string): NicknameSaveDecision {
  const cleaned = normalizeProviderNickname(draft);
  if (cleaned === null) {
    if (view.kind === "empty" || (view.kind === "provider" && !view.hasStoredCustom)) return { kind: "noop" };
    return { kind: "save", raw: "" };
  }
  const providerNick = view.kind === "provider" ? view.display : view.kind === "custom_over_provider" ? view.providerNote.nickname : null;
  if (providerNick !== null && cleaned === providerNick) {
    if (view.kind === "provider" && !view.hasStoredCustom) return { kind: "noop" };
    return { kind: "save", raw: "" };
  }
  const length = graphemeCount(cleaned);
  if (length > MAX_DISPLAY_NAME) {
    return { kind: "too_long", length, max: MAX_DISPLAY_NAME };
  }
  if ((view.kind === "custom" || view.kind === "custom_over_provider") && cleaned === view.display) {
    return { kind: "noop" };
  }
  return { kind: "save", raw: cleaned };
}
