import type { AccountProvider } from "../../api/generated/AccountProvider";
import { normalizeDisplayName } from "../../persist/profile";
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
  | { kind: "custom_over_provider"; display: string; actionLabel: "바꾸기"; initialDraft: string; providerNote: { text: string; revertLabel: "되돌리기" } };

export type NicknameSaveDecision = { changed: false } | { changed: true; raw: string };

export function nicknameView({ provider, customName, providerNickname }: NicknameInput): NicknameView {
  const custom = customName === null ? null : normalizeDisplayName(customName);
  const trimmedProvider = providerNickname === null ? "" : providerNickname.trim();
  const providerNick = trimmedProvider === "" ? null : trimmedProvider;
  if (custom !== null && providerNick !== null) {
    return {
      kind: "custom_over_provider",
      display: custom,
      actionLabel: "바꾸기",
      initialDraft: custom,
      providerNote: { text: `${PROVIDER_NAME[provider]} 닉네임: ${providerNick}`, revertLabel: "되돌리기" },
    };
  }
  if (custom !== null) {
    return { kind: "custom", display: custom, actionLabel: "바꾸기", initialDraft: custom, providerNote: null };
  }
  if (providerNick !== null) {
    return { kind: "provider", display: providerNick, actionLabel: "바꾸기", initialDraft: providerNick, providerNote: null };
  }
  return { kind: "empty", display: NO_NICKNAME_TEXT, actionLabel: "정하기", initialDraft: "", providerNote: null };
}

export function nicknameDraftToSave(view: NicknameView, draft: string): NicknameSaveDecision {
  if (view.kind === "provider" && (draft === view.initialDraft || normalizeDisplayName(draft) === view.display)) {
    return { changed: false };
  }
  return { changed: true, raw: draft };
}
