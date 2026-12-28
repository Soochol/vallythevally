import { LINK_FAILED_TEXT } from "./linkText";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Connection } from "../../api/connection";
import { formatKstClock } from "../../lib/time";
import { describeMarketDay } from "../../lib/marketSession";
import { linkDotTone } from "../system-settings/linkDot";
import { actionView, connectingText, disconnectedText, isWaitingStep, type LinkActionView, linkAction, RESTART_REALTIME } from "./linkAction";
import type { KiwoomLinkProblem } from "../../api/generated/KiwoomLinkProblem";

export type ConnectionTone = "gray" | "mint" | "amber" | "red";

export interface PulseRequest {
  count: number;
  key: number;
}

export interface ConnectionNotice {
  title: string;
  detail: string;
}

export interface ConnectionView {
  tone: ConnectionTone;
  notice?: ConnectionNotice;
  pulse: PulseRequest | null;
  recovered: boolean;
  text: string;
  brief: string;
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
const SERVER_DOWN_TEXT = "서버에 다시 연결하는 중";
const WAITING_TITLE = "발급 간격 대기";
const LAST_VALUES_STAY = "화면에는 마지막 값이 보입니다. 연결되면 빈 구간을 저절로 채웁니다.";
const HEADLINE_END = /[:.]\s/;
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

export function connectionNotice(view: ConnectionView): ConnectionNotice {
  if (view.notice !== undefined) return view.notice;
  const [title = "", ...rest] = view.text.split(HEADLINE_END);
  return { title, detail: rest.length === 0 ? "" : view.text.slice(title.length + 2) };
}

const GO_SETTINGS = "시스템 설정에서 확인하세요";

const FAILURE_BRIEF: Record<KiwoomLinkProblem, string> = {
  authBlocked8050: "인증 차단",
  keyNeedsCheck: "키 확인 필요",
  tokenFileUnusable: "토큰 파일 오류",
  keyFileUnusable: "키 파일 오류",
  issueIntervalWait: "발급 대기",
  authUncertain: "인증 확인 필요",
  network: "끊김",
  upstreamNotAnswering: "무응답",
  pathStopped: "실시간 멈춤",
};

function beforeConnectBrief(link: KiwoomLinkStatus): string {
  switch (link.state) {
    case "noKey":
      return "키 없음";
    case "disconnected":
    case "connected":
      return "연결 전";
    case "connecting":
      return isWaitingStep(link) ? "발급 대기" : "연결 중";
    case "failed":
      return link.problem === null ? "연결 실패" : FAILURE_BRIEF[link.problem];
    default: {
      const _exhaustive: never = link.state;
      return _exhaustive;
    }
  }
}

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

function beforeConnectText(link: KiwoomLinkStatus, now: UnixSeconds): string | null {
  switch (link.state) {
    case "noKey":
      return "시세 키가 없습니다: 시스템 설정에서 넣으세요";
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
export function connectionView(c: Connection, now: UnixSeconds, link: KiwoomLinkStatus | null = null, context: ConnectionContext = CALM): ConnectionView {
  const view = connectionBase(c, now, link, context);
  return { ...view, pulse: null, recovered: false };
}

type ViewBase = Pick<ConnectionView, "tone" | "notice" | "text" | "brief" | "action">;

function connectionBase(c: Connection, now: UnixSeconds, link: KiwoomLinkStatus | null, context: ConnectionContext): ViewBase {
  if (context.offline) return { tone: "red", action: null, text: OFFLINE_TEXT, brief: "인터넷 끊김", notice: { title: OFFLINE_TEXT, detail: LAST_VALUES_STAY } };
  if (c.socket !== "open") return { tone: context.serverDownSeconds >= SERVER_DOWN_RED_AFTER_SECONDS ? "red" : "amber", action: null, text: SERVER_DOWN_TEXT, brief: "서버 재연결", notice: { title: SERVER_DOWN_TEXT, detail: LAST_VALUES_STAY } };
  const linkText = link && beforeConnectText(link, now);
  if (link && linkText) {
    const action = linkAction(link);
    const waiting = isWaitingStep(link) ? { notice: { title: WAITING_TITLE, detail: linkText.slice(WAITING_TITLE.length + 3) } } : {};
    return { tone: linkDotTone(link), ...waiting, text: linkText, brief: beforeConnectBrief(link), action: action && actionView(action, now) };
  }
  const { realtime, since, backfilling } = c.status;
  switch (realtime) {
    case "notConnected":
      return { tone: "gray", action: null, text: "시세에 연결하지 않았습니다", brief: "연결 전" };
    case "halted":
      return { tone: "red", action: RESTART_REALTIME, text: "실시간 멈춤: 실시간 다시 연결을 누르세요", brief: "실시간 멈춤" };
    case "reconnecting":
      return { tone: "amber", action: null, text: `시세에 다시 연결하는 중 (${formatKstClock(since)}부터)`, brief: "재연결 중", notice: { title: "시세에 다시 연결하는 중", detail: `${formatKstClock(since)}부터 끊겼습니다. 연결되면 빈 구간을 저절로 채웁니다.` } };
    case "live": {
      if (backfilling) return { tone: "amber", action: null, text: "끊긴 구간 메우는 중", brief: "끊김 메움 중", notice: { title: "끊긴 구간 메우는 중", detail: "끊긴 동안 받지 못한 시세를 채우고 있습니다." } };
      const day = describeMarketDay(now, c.status.marketClosedToday ?? context.marketClosedToday);
      if (day.openNow) {
        return { tone: "mint", action: null, text: "실시간 연결됨", brief: "실시간" };
      }
      return { tone: "mint", action: null, text: `${day.sessionLabel}: 체결 없음`, brief: "체결 없음" };
    }
    default: {
      const _exhaustive: never = realtime;
      return _exhaustive;
    }
  }
}
