import { formatKstClock } from "../../lib/time";
import { STALE_AFTER_SECONDS } from "../pages/Freshness";

export type PhoneHeatmapStatusTone = "ok" | "warn" | "closed";

export interface PhoneHeatmapStatus {
  readonly tone: PhoneHeatmapStatusTone;
  readonly text: string;
}

export interface PhoneHeatmapStatusInput {
  readonly receivedAt: number | null;
  readonly now: number;
  readonly failed: boolean;
  readonly marketClosed: boolean;
}

export function formatDelayAge(delaySeconds: number): string {
  const minutes = Math.max(1, Math.floor(delaySeconds / 60));
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

export function formatPhoneHeatmapStatus({
  receivedAt,
  now,
  failed,
  marketClosed,
}: PhoneHeatmapStatusInput): PhoneHeatmapStatus | null {
  if (failed) {
    if (receivedAt === null) {
      return { tone: "warn", text: "받지 못함" };
    }
    return { tone: "warn", text: `받지 못함 · ${formatKstClock(receivedAt)}` };
  }

  if (marketClosed) {
    if (receivedAt === null) {
      return { tone: "closed", text: "장 마감" };
    }
    return { tone: "closed", text: `장 마감 ${formatKstClock(receivedAt)}` };
  }

  if (receivedAt === null) {
    return null;
  }

  const age = now - receivedAt;
  if (age > STALE_AFTER_SECONDS) {
    return {
      tone: "warn",
      text: `${formatKstClock(receivedAt)} · ${formatDelayAge(age)}`,
    };
  }

  return { tone: "ok", text: formatKstClock(receivedAt) };
}
