import { type BroadcastKind, type BroadcastSeverity, formatFullDateTime, type OpsBroadcastItem, type OpsReportItem, type SanctionItem } from "../../api/community";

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
  return posted ? "종 알림 목록과 게시판 공지 글에 보입니다" : "종 알림 목록에만 보입니다";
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
