import { LINK_FAILED_TEXT } from "./linkText";
import type { Broker } from "../../api/generated/Broker";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Connection } from "../../api/socket";
import { formatKstClock } from "../../chart/time";
import { isMarketOpenForDay, sessionLabelOf } from "../../lib/marketSession";
import { BROKERS } from "../system-settings/brokers";
import { linkDotTone } from "../system-settings/linkDot";
import { actionView, connectingText, disconnectedText, type LinkActionView, linkAction, RESTART_REALTIME } from "./linkAction";

export type ConnectionTone = "gray" | "mint" | "amber" | "red";

export interface PulseRequest {
  count: number;
  key: number;
}

export interface ConnectionView {
  tone: ConnectionTone;
  pulse: PulseRequest | null;
  recovered: boolean;
  text: string;
  action: LinkActionView | null;
}

export interface ConnectionContext {
  offline: boolean;
  serverDownSeconds: number;
  marketClosedToday?: boolean;
}

export const SERVER_DOWN_RED_AFTER_SECONDS = 10;
export const WORSENED_PULSE_COUNT = 3;
export const RECOVERY_SHOW_MS = 4000;
export const OFFLINE_TEXT = "인터넷 연결 없음";
const CALM: ConnectionContext = { offline: false, serverDownSeconds: 0 };

export function worsenedPulseCount(previous: ConnectionTone, next: ConnectionTone): number {
  if (previous === "mint" && (next === "amber" || next === "red")) return WORSENED_PULSE_COUNT;
  if (previous === "amber" && next === "red") return WORSENED_PULSE_COUNT;
  return 0;
}

export function recoveredText(downSeconds: number): string {
  const seconds = Math.max(1, Math.round(downSeconds));
  const lost = seconds < 60 ? `${seconds}초` : `${Math.round(seconds / 60)}분`;
  return `다시 연결됨 · ${lost} 끊김 메움`;
}

const GO_SETTINGS = "시스템 설정에서 확인하세요";

function failureText(link: KiwoomLinkStatus): string {
  switch (link.problem) {
    case "authBlocked8050":
      return `시세 인증 차단: ${GO_SETTINGS}`;
    case "keyNeedsCheck":
      return `키 확인 필요: ${GO_SETTINGS}`;
    case "tokenFileUnusable":
      return `토큰 파일을 쓸 수 없습니다: ${GO_SETTINGS}`;
    case "keyFileUnusable":
      return `키 파일을 쓸 수 없습니다: ${GO_SETTINGS}`;
    case "issueIntervalWait":
      return "토큰 발급 간격을 기다리는 중";
    case "authUncertain":
      return `인증을 확신할 수 없습니다: ${GO_SETTINGS}`;
    case "network":
      return "시세 연결에 닿지 못했습니다: 네트워크를 확인하세요";
    case "upstreamNotAnswering":
      return "증권사 서버가 지금 응답하지 않습니다. 자동으로 다시 연결합니다";
    case "pathStopped":
      return "실시간 멈춤: 서버를 다시 켜야 합니다";
    case null:
      return LINK_FAILED_TEXT;
    default: {
      const _exhaustive: never = link.problem;
      return _exhaustive;
    }
  }
}

function beforeConnectText(link: KiwoomLinkStatus, now: UnixSeconds, broker: Broker): string | null {
  const name = BROKERS[broker].shortName;
  switch (link.state) {
    case "noKey":
      return `${name} 키가 없습니다: 시스템 설정에서 넣으세요`;
    case "disconnected":
      return disconnectedText(link);
    case "connecting":
      return connectingText(link, now);
    case "failed":
      return failureText(link);
    case "connected":
      return null;
    default: {
      const _exhaustive: never = link.state;
      return _exhaustive;
    }
  }
}

/** 상태 줄의 점과 문장(frontend.md §2.2). */
export function connectionView(c: Connection, now: UnixSeconds, link: KiwoomLinkStatus | null = null, broker: Broker = "kiwoom", context: ConnectionContext = CALM): ConnectionView {
  const view = connectionBase(c, now, link, broker, context);
  return { ...view, pulse: null, recovered: false };
}

type ViewBase = Pick<ConnectionView, "tone" | "text" | "action">;

function connectionBase(c: Connection, now: UnixSeconds, link: KiwoomLinkStatus | null, broker: Broker, context: ConnectionContext): ViewBase {
  const name = BROKERS[broker].shortName;
  if (context.offline) return { tone: "red", action: null, text: OFFLINE_TEXT };
  if (c.socket !== "open") return { tone: context.serverDownSeconds >= SERVER_DOWN_RED_AFTER_SECONDS ? "red" : "amber", action: null, text: "서버에 다시 연결하는 중" };
  const linkText = link && beforeConnectText(link, now, broker);
  if (link && linkText) {
    const action = linkAction(link);
    return { tone: linkDotTone(link), text: linkText, action: action && actionView(action, now) };
  }
  const { realtime, since, backfilling } = c.status;
  switch (realtime) {
    case "notConnected":
      return { tone: "gray", action: null, text: "시세에 연결하지 않았습니다" };
    case "halted":
      return { tone: "red", action: RESTART_REALTIME, text: "실시간 멈춤: 실시간 다시 연결을 누르세요" };
    case "reconnecting":
      return { tone: "amber", action: null, text: `시세에 다시 연결하는 중 (${formatKstClock(since)}부터)` };
    case "live": {
      if (backfilling) return { tone: "amber", action: null, text: "끊긴 구간 메우는 중" };
      const closedOverride = c.status.marketClosedToday ?? (context.marketClosedToday ? true : undefined);
      if (isMarketOpenForDay(now, closedOverride)) {
        return { tone: "mint", action: null, text: broker === "kiwoom" ? "실시간 연결됨" : `${name} 실시간 연결됨` };
      }
      const closedLabel = sessionLabelOf("closed", now, closedOverride === true, closedOverride);
      return { tone: "mint", action: null, text: broker === "kiwoom" ? `${closedLabel}: 체결 없음` : `${name} ${closedLabel}: 체결 없음` };
    }
    default: {
      const _exhaustive: never = realtime;
      return _exhaustive;
    }
  }
}
