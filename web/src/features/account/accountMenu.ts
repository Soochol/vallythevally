import type { ApiRequestError } from "../../api/http";
import { formatKstMinute } from "../../lib/time";
import { RATE_LIMITED_TEXT } from "../../lib/loginFailure";

export const DELETE_PHRASE = "계정 삭제";

export const formatSignedInAt = (seconds: number): string => formatKstMinute(seconds);

export function deleteFailureText(error: ApiRequestError | null): string {
  if (error?.reason === "rate_limited" || error?.serverCode === "rate_limited") return RATE_LIMITED_TEXT;
  return `${error?.message ?? "계정을 지우지 못했습니다"}. 지워졌는지 알 수 없으면 시스템 설정을 다시 열어 상태를 확인하세요`;
}
