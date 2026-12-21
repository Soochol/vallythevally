import type { RequestKind, RequestStatus } from "../../api/requests";
import type { BadgeTone } from "../ui/Badge";

export const REQUEST_BODY_MAX = 2000;
export const REQUEST_MAX_IMAGES = 4;

export interface RequestKindOption {
  readonly id: RequestKind;
  readonly label: string;
  readonly placeholder: string;
}

export const REQUEST_KINDS = [
  { id: "feature", label: "기능 요청", placeholder: "어떤 기능이 왜 필요한지 적어 주세요" },
  { id: "bug", label: "오류", placeholder: "무엇을 하다가 어떤 문제가 생겼는지 적어 주세요" },
  { id: "other", label: "기타", placeholder: "궁금한 점이나 하고 싶은 말을 적어 주세요" },
] as const satisfies readonly RequestKindOption[];

export interface RequestStatusBadge {
  readonly label: string;
  readonly tone: BadgeTone;
}

const USER_STATUS_BADGES: Readonly<Record<RequestStatus, RequestStatusBadge>> = {
  waiting: { label: "답변 대기", tone: "neutral" },
  answered: { label: "답변 옴", tone: "success" },
  done: { label: "완료", tone: "neutral" },
};

const OPS_STATUS_BADGES: Readonly<Record<RequestStatus, RequestStatusBadge>> = {
  waiting: { label: "답변 필요", tone: "warning" },
  answered: { label: "답변함", tone: "neutral" },
  done: { label: "완료", tone: "neutral" },
};

export function requestKindLabel(kind: RequestKind): string {
  switch (kind) {
    case "feature":
      return "기능 요청";
    case "bug":
      return "오류";
    case "other":
      return "기타";
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function requestKindPlaceholder(kind: RequestKind): string {
  switch (kind) {
    case "feature":
      return REQUEST_KINDS[0].placeholder;
    case "bug":
      return REQUEST_KINDS[1].placeholder;
    case "other":
      return REQUEST_KINDS[2].placeholder;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function userRequestStatusBadge(status: RequestStatus): RequestStatusBadge {
  return USER_STATUS_BADGES[status];
}

export function opsRequestStatusBadge(status: RequestStatus): RequestStatusBadge {
  return OPS_STATUS_BADGES[status];
}

export function extractRequestId(pathname: string, paramId?: string): string | null {
  if (paramId && paramId.trim() !== "") return paramId;
  const match = /^\/requests\/([^/]+)\/?$/.exec(pathname);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}
