import { type BroadcastKind, type BroadcastSeverity, type ChatPauseItem, formatFullDateTime, type OpsBroadcastItem, type OpsReportItem, type SanctionItem } from "../../api/community";

export type BroadcastState = "live" | "expired" | "retracted";

export const BROADCAST_STATE_LABELS: Record<BroadcastState, string> = { live: "게시 중", expired: "만료", retracted: "거둠" };

export function broadcastState(item: OpsBroadcastItem, nowMs: number): BroadcastState {
  if (item.retractedAtMs !== null) return "retracted";
  return item.visibleUntilMs > nowMs ? "live" : "expired";
}

export function broadcastPeriod(item: OpsBroadcastItem, nowMs: number): string {
  if (item.retractedAtMs !== null) return `${formatFullDateTime(item.retractedAtMs)} 거둠`;
  return `${formatFullDateTime(item.visibleUntilMs)}${item.visibleUntilMs > nowMs ? "까지" : " 만료"}`;
}

export function reachText(kind: BroadcastKind, severity: BroadcastSeverity): string {
  const posted = kind !== "broadcast";
  if (severity === "important") return `접속한 사용자의 화면 위에 띠로 한 번 ${posted ? "뜨고 게시판 공지 글로도 올라갑니다" : "뜹니다"}`;
  return posted ? "알림 목록과 게시판 공지 글에 보입니다" : "알림 목록에만 보입니다";
}

export const isReviewed = (report: OpsReportItem): boolean => report.status === "reviewed";

export function sanctionEndedLabel(sanction: SanctionItem): string {
  return sanction.liftedAtMs === null ? "만료" : "해제됨";
}

export function sanctionUntil(sanction: SanctionItem): string {
  return sanction.expiresAtMs === null ? "기한 없음" : `${formatFullDateTime(sanction.expiresAtMs)}까지`;
}

export function isDeletedPost(report: OpsReportItem): boolean {
  return report.targetKind === "post" && report.targetPreview === null;
}

const REPEAT_OFFENDER_STEP = 3;

export const CHAT_PAUSE_REASONS: Record<ChatPauseItem["reason"], string> = { repeat: "같은 말 되풀이", burst: "쉬지 않고 보냄" };

export const needsOperator = (pause: ChatPauseItem): boolean => pause.active && pause.step >= REPEAT_OFFENDER_STEP;

export function pauseLength(pause: ChatPauseItem): string {
  const minutes = Math.round((pause.untilMs - pause.startedAtMs) / 60_000);
  return minutes >= 60 ? `${minutes / 60}시간` : `${minutes}분`;
}

export function pauseState(pause: ChatPauseItem): string {
  if (pause.liftedAtMs !== null) return "해제됨";
  return pause.active ? `자동 ${pauseLength(pause)}` : "끝남";
}
