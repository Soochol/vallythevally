import type { AssistProgress } from "../../api/generated/AssistProgress";
import type { AssistRefusal } from "../../api/generated/AssistRefusal";
import type { AssistUsage } from "../../api/generated/AssistUsage";
import type { QuotaScope } from "../../api/generated/QuotaScope";
import type { ScriptAssistStatus } from "../../api/generated/ScriptAssistStatus";
import { ApiRequestError } from "../../api/http";
import type { DiffLine, SpeechMode } from "./offline";

export type Availability =
  | { kind: "loading" }
  | { kind: "signedOut" }
  | { kind: "disabled" }
  | { kind: "ready"; usage: AssistUsage; dayResetAt: string }
  | { kind: "quota"; scope: QuotaScope; retryAt: string; usage: AssistUsage | null }
  | { kind: "budget"; retryAt: string; usage: AssistUsage | null }
  | { kind: "paused"; retryAt: string | null }
  | { kind: "blocked"; retryAt: string | null }
  | { kind: "error"; message: string };

export type Turn =
  | { kind: "idle" }
  | { kind: "asking"; stage: AssistProgress["stage"]; attempt: number; startedAt: number }
  | { kind: "preview"; mode: SpeechMode; source: string; diff: DiffLine[]; attempts: number; askedFrom: string };

export const REQUEST_DEADLINE_SECONDS = 90;

export function availabilityFromStatus(status: ScriptAssistStatus): Availability {
  switch (status.availability) {
    case "disabled":
      return { kind: "disabled" };
    case "budgetExhausted":
      return { kind: "budget", retryAt: status.retryAt ?? status.dayResetAt, usage: status.usage };
    case "upstreamPaused":
      return { kind: "paused", retryAt: status.retryAt };
    case "blocked":
      return { kind: "blocked", retryAt: status.retryAt };
    case "ready":
      return status.usage === null ? { kind: "disabled" } : { kind: "ready", usage: status.usage, dayResetAt: status.dayResetAt };
  }
}

export function availabilityFromError(error: unknown): Availability {
  if (error instanceof ApiRequestError && error.code === "signed_out") return { kind: "signedOut" };
  return { kind: "error", message: "AI 보조를 불러오지 못했습니다" };
}

export function availabilityFromRefusal(refusal: AssistRefusal): Availability | null {
  switch (refusal.code) {
    case "ai_disabled":
      return { kind: "disabled" };
    case "ai_quota_exceeded":
      return refusal.scope === null || refusal.retryAt === null ? null : { kind: "quota", scope: refusal.scope, retryAt: refusal.retryAt, usage: refusal.usage };
    case "ai_budget_exhausted":
      return refusal.retryAt === null ? null : { kind: "budget", retryAt: refusal.retryAt, usage: refusal.usage };
    case "ai_upstream_paused":
    case "ai_busy":
      return { kind: "paused", retryAt: refusal.retryAt };
    case "ai_blocked":
      return { kind: "blocked", retryAt: refusal.retryAt };
    default:
      return null;
  }
}

const KST_LABEL = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

export function kstLabel(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? iso : KST_LABEL.format(at);
}

export interface Copy {
  chip: string;
  note: string | null;
  tone: "ready" | "off" | "warning" | "danger";
}

export function remaining(limit: number, spent: number): number {
  return Math.max(0, limit - spent);
}

export function copyFor(availability: Availability): Copy {
  switch (availability.kind) {
    case "loading":
      return { chip: "AI 보조 확인 중", note: null, tone: "off" };
    case "signedOut":
      return { chip: "AI 보조 꺼짐", note: "로그인하면 AI 보조를 쓸 수 있습니다", tone: "off" };
    case "disabled":
      return { chip: "AI 보조 꺼짐", note: "지금은 AI 보조를 쓸 수 없습니다. 말로 쓰기는 AI 없이 계속 쓸 수 있습니다", tone: "off" };
    case "error":
      return { chip: "AI 보조 꺼짐", note: availability.message, tone: "off" };
    case "ready":
      return {
        chip: `AI 보조 · 오늘 ${remaining(availability.usage.limits.dayCalls, availability.usage.spent.dayCalls)}/${availability.usage.limits.dayCalls}회 남음`,
        note: `이번 달 ${remaining(availability.usage.limits.monthCalls, availability.usage.spent.monthCalls)}/${availability.usage.limits.monthCalls}회 남음 · 컴파일 검사에 떨어져 다시 묻는 데 1회 더 씁니다`,
        tone: "ready",
      };
    case "quota":
      return { chip: "AI 보조 · 한도 소진", note: `${quotaText(availability.scope)} ${kstLabel(availability.retryAt)}부터 다시 물을 수 있습니다`, tone: "warning" };
    case "budget":
      return { chip: "AI 보조 · 오늘 마감", note: `오늘 AI 보조 예산이 다 찼습니다. 내 사용량은 줄지 않았습니다. ${kstLabel(availability.retryAt)}에 다시 열립니다`, tone: "danger" };
    case "paused":
      return { chip: "AI 보조 · 잠시 쉬는 중", note: availability.retryAt === null ? "AI 서버가 붐빕니다. 잠시 뒤 다시 해 보세요" : `AI 서버가 붐빕니다. ${kstLabel(availability.retryAt)} 이후에 다시 해 보세요`, tone: "warning" };
    case "blocked":
      return { chip: "AI 보조 꺼짐", note: availability.retryAt === null ? "이 계정은 AI 보조를 쓸 수 없습니다" : `${kstLabel(availability.retryAt)}부터 AI 보조를 쓸 수 있습니다`, tone: "off" };
  }
}

function quotaText(scope: QuotaScope): string {
  switch (scope) {
    case "dayCalls":
      return "오늘 AI 요청 횟수를 다 썼습니다.";
    case "dayTokens":
      return "오늘 AI 토큰을 다 썼습니다.";
    case "monthCalls":
      return "이번 달 AI 요청 횟수를 다 썼습니다.";
    case "monthTokens":
      return "이번 달 AI 토큰을 다 썼습니다.";
  }
}

export function withUsage(availability: Availability, usage: AssistUsage): Availability {
  return availability.kind === "ready" ? { ...availability, usage } : availability;
}

export function stageLabel(stage: AssistProgress["stage"], attempt: number): string {
  switch (stage) {
    case "asking":
      return `AI에게 묻는 중 (${attempt}번째)`;
    case "checking":
      return `컴파일 검사 중 (${attempt}번째 답)`;
    case "retrying":
      return `오류를 알려 다시 묻는 중 (${attempt}번째)`;
  }
}

export function changeSummary(diff: DiffLine[]): string {
  const added = diff.filter((line) => line.kind === "add").length;
  const removed = diff.filter((line) => line.kind === "del").length;
  return `${added}줄 추가 · ${removed}줄 삭제`;
}

export function secondsLeft(retryAt: string | null, now: number): number {
  if (retryAt === null) return 0;
  const at = new Date(retryAt).getTime();
  return Number.isNaN(at) ? 0 : Math.max(0, Math.ceil((at - now) / 1000));
}
