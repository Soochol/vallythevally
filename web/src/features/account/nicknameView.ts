import type { AccountProvider } from "../../api/generated/AccountProvider";
import { normalizeDisplayName, normalizeProviderNickname } from "../../persist/profile";
import { PROVIDER_NAME } from "./provider";

export const NO_NICKNAME_TEXT = "닉네임 없음";

export interface NicknameInput {
  provider: AccountProvider;
  customName: string | null;
  providerNickname: string | null;
}

export type NicknameView =
  | { kind: "empty"; display: typeof NO_NICKNAME_TEXT; actionLabel: "정하기"; initialDraft: ""; providerNote: null }
  | { kind: "provider"; display: string; actionLabel: "바꾸기"; initialDraft: string; providerNote: null }
  | { kind: "custom"; display: string; actionLabel: "바꾸기"; initialDraft: string; providerNote: null }
  | {
      kind: "custom_over_provider";
      display: string;
      actionLabel: "바꾸기";
      initialDraft: string;
      providerNote: { nickname: string; text: string; revertLabel: "되돌리기" };
    };

export type NicknameSaveDecision = { changed: false } | { changed: true; raw: string };

export function nicknameView({ provider, customName, providerNickname }: NicknameInput): NicknameView {
  const custom = customName === null ? null : normalizeDisplayName(customName);
  const providerNick = normalizeProviderNickname(providerNickname);
  if (custom !== null && providerNick !== null && custom !== providerNick) {
    return {
      kind: "custom_over_provider",
      display: custom,
      actionLabel: "바꾸기",
      initialDraft: custom,
      providerNote: { nickname: providerNick, text: `${PROVIDER_NAME[provider]} 닉네임: ${providerNick}`, revertLabel: "되돌리기" },
    };
  }
  if (custom !== null && providerNick === null) {
    return { kind: "custom", display: custom, actionLabel: "바꾸기", initialDraft: custom, providerNote: null };
  }
  if (providerNick !== null) {
    return { kind: "provider", display: providerNick, actionLabel: "바꾸기", initialDraft: providerNick, providerNote: null };
  }
  return { kind: "empty", display: NO_NICKNAME_TEXT, actionLabel: "정하기", initialDraft: "", providerNote: null };
}

export function nicknameDraftToSave(view: NicknameView, draft: string): NicknameSaveDecision {
  const cleaned = normalizeProviderNickname(draft);
  switch (view.kind) {
    case "provider":
      return cleaned === view.display ? { changed: false } : { changed: true, raw: draft };
    case "custom_over_provider":
      return cleaned === view.providerNote.nickname ? { changed: true, raw: "" } : { changed: true, raw: draft };
    case "empty":
    case "custom":
      return { changed: true, raw: draft };
    default: {
      const _exhaustive: never = view;
      return _exhaustive;
    }
  }
}
