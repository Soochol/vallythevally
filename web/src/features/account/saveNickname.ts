import type { QueryClient } from "@tanstack/react-query";
import { updateNickname } from "../../api/community";
import { ApiRequestError } from "../../api/http";
import { normalizeProviderNickname } from "../../persist/profile";
import { useSessionProfileStore } from "../../session/session";

export const COMMUNITY_NICKNAME_MAX = 12;

export type NicknameCheck =
  | { readonly kind: "ok"; readonly name: string }
  | { readonly kind: "refused"; readonly message: string };

export function checkNickname(raw: string): NicknameCheck {
  const name = normalizeProviderNickname(raw);
  if (name === null) return { kind: "refused", message: "닉네임을 입력하세요" };
  const length = Array.from(name).length;
  if (length > COMMUNITY_NICKNAME_MAX) {
    return { kind: "refused", message: `닉네임은 최대 ${COMMUNITY_NICKNAME_MAX}자까지입니다 (현재 ${length}자)` };
  }
  return { kind: "ok", name };
}

export async function saveNickname(name: string, queryClient: QueryClient): Promise<string> {
  const { nickname } = await updateNickname(name);
  useSessionProfileStore.setState({ chosenNickname: nickname });
  void queryClient.invalidateQueries({ queryKey: ["community"] });
  return nickname;
}

export function nicknameSaveFailure(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : "닉네임을 저장하지 못했습니다";
}
