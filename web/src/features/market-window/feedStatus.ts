import { useRef } from "react";
import type { FeedCloseReason } from "../../api/generated/contract/FeedCloseReason";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import { formatClock } from "./format";

export type FeedSubject = "호가" | "체결" | "프로그램";

const SUBJECT_PARTICLE: Readonly<Record<FeedSubject, { readonly ga: string; readonly reul: string }>> = {
  호가: { ga: "호가가", reul: "호가를" },
  체결: { ga: "체결이", reul: "체결을" },
  프로그램: { ga: "프로그램이", reul: "프로그램을" },
};

export function feedRejectionText(code: SubErrorCode, subject: FeedSubject = "호가"): string {
  const particle = SUBJECT_PARTICLE[subject];
  switch (code) {
    case "realtime_limit":
      return `실시간 자리가 부족해 ${particle.ga} 갱신되지 않습니다`;
    case "kiwoom_unavailable":
      return `시세에 연결되지 않아 ${particle.ga} 갱신되지 않습니다`;
    case "unknown_symbol":
      return "알 수 없는 종목입니다";
    case "bad_request":
      return `${particle.reul} 구독하지 못했습니다`;
  }
}

export function feedDownText(since: number | null, reason?: FeedCloseReason | null): string {
  if (reason === "connection_limit") return "동시 연결 상한 초과 · 60초마다 다시 시도";
  return `실시간 끊김${since !== null ? ` · ${formatClock(Math.floor(since / 1000))}부터` : ""} · 다시 잇는 중`;
}

export function useFeedDownSince(connected: boolean): number | null {
  const since = useRef<number | null>(null);
  if (connected) since.current = null;
  else if (since.current === null) since.current = Date.now();
  return since.current;
}

export interface ResolvableFeedStatus {
  readonly connected: boolean;
  readonly rejected: SubErrorCode | null;
  readonly downSince: number | null;
  readonly downReason?: FeedCloseReason | null;
}

export function resolveFeedStatus<T extends ResolvableFeedStatus>(feed: T, feedClosed: boolean): T {
  if (!feedClosed) return feed;
  const rejected = feed.rejected === "realtime_limit" ? null : feed.rejected;
  const connected = feed.connected || feed.downReason !== "connection_limit";
  const downSince = connected ? null : feed.downSince;
  const downReason = connected ? null : feed.downReason;
  if (
    rejected === feed.rejected
    && connected === feed.connected
    && downSince === feed.downSince
    && downReason === feed.downReason
  ) {
    return feed;
  }
  return { ...feed, connected, rejected, downSince, downReason };
}
