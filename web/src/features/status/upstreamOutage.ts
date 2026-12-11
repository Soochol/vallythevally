import type { ApiErrorReason } from "../../api/generated/ApiErrorReason";
import type { KiwoomLinkStatus } from "../../api/generated/KiwoomLinkStatus";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Connection } from "../../api/socket";
import { formatKstClock } from "../../chart/time";
import { serverNow, useServerClock } from "../../stores/serverClock";

export const UPSTREAM_MAINTENANCE = "upstream_maintenance" satisfies ApiErrorReason;

const CROWDED_REASONS: readonly (ApiErrorReason | null)[] = ["rate_limited"];
const ACCOUNT_REASONS: readonly (ApiErrorReason | null)[] = ["account_read_limit"];

export type FailureCause = "upstream" | "crowded" | "account" | "network" | "other";

interface Failure {
  code: string;
  reason: ApiErrorReason | null;
  retryAt: UnixSeconds | null;
}

export function isUpstreamMaintenance(error: Pick<Failure, "reason">): boolean {
  return error.reason === UPSTREAM_MAINTENANCE;
}

export function failureCause(error: Failure): FailureCause {
  if (error.code === "network") return "network";
  if (isUpstreamMaintenance(error)) return "upstream";
  if (ACCOUNT_REASONS.includes(error.reason)) return "account";
  if (CROWDED_REASONS.includes(error.reason)) return "crowded";
  return "other";
}

export function serverSecondsNow(): UnixSeconds {
  return Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
}

export function waitPhrase(retryAt: UnixSeconds | null, now: UnixSeconds): string | null {
  if (retryAt === null) return null;
  const seconds = Math.ceil(retryAt - now);
  if (seconds <= 0) return "곧";
  return seconds < 60 ? `${seconds}초 뒤` : `${Math.ceil(seconds / 60)}분 뒤`;
}

export const ACCOUNT_LIMIT_TITLE = "요청이 잠시 많아 곧 다시 불러옵니다";
export const ACCOUNT_LIMIT_STOPPED_TITLE = "요청이 잠시 많아 불러오지 못했습니다";

export interface CauseText {
  title: string;
  detail: string;
}

export function causeText(error: Failure, now: UnixSeconds, retrying = true): CauseText | null {
  const wait = waitPhrase(error.retryAt, now);
  const cause = failureCause(error);
  switch (cause) {
    case "upstream":
      return { title: "시세를 잠시 받지 못하고 있습니다", detail: wait ? `${wait} 다시 시도하세요` : "잠시 뒤 다시 시도하세요" };
    case "crowded":
      return { title: "공용 조회가 몰렸습니다", detail: wait ? `${wait} 다시 시도하세요` : "잠시 뒤 다시 시도하세요" };
    case "account":
      return retrying ? { title: ACCOUNT_LIMIT_TITLE, detail: "바로 받으려면 다시 시도하세요" } : { title: ACCOUNT_LIMIT_STOPPED_TITLE, detail: "잠시 뒤 다시 시도하세요" };
    case "network":
      return { title: "서버에 연결하지 못했습니다", detail: "네트워크를 확인한 뒤 다시 시도하세요" };
    case "other":
      return null;
    default: {
      const _exhaustive: never = cause;
      return _exhaustive;
    }
  }
}


const MANUAL_ACTION_DETAIL: Partial<Record<ApiErrorReason, string>> = {
  auth_blocked: "등록되지 않은 위치에서 접속해 막혔습니다. 시스템 설정에서 접속 IP를 확인하세요",
  auth_indeterminate: "인증 결과를 확인하지 못했습니다. 시스템 설정에서 연결 상태를 확인하세요",
  token_invalid: "인증이 만료되었습니다. 시스템 설정에서 다시 연결하세요",
  token_file: "저장된 인증 정보를 읽지 못했습니다. 시스템 설정에서 다시 연결하세요",
  issue_interval: "인증을 다시 받을 수 있을 때까지 기다려야 합니다. 잠시 뒤 시스템 설정에서 확인하세요",
  not_configured: "연결 설정이 없습니다. 시스템 설정에서 연결을 설정하세요",
};

export function manualActionDetail(reason: ApiErrorReason | null): string {
  return (reason === null ? undefined : MANUAL_ACTION_DETAIL[reason]) ?? "시스템 설정에서 연결 상태를 확인하세요";
}

function reasonDetail(reason: ApiErrorReason | null): string {
  switch (reason) {
    case "not_connected":
      return "연결을 확인한 뒤 다시 시도하세요";
    case "kiwoom_timeout":
    case "kiwoom_unreachable":
      return "응답이 늦어지고 있습니다. 잠시 뒤 다시 시도하세요";
    default:
      return "잠시 뒤 다시 시도하세요";
  }
}

export function neutralFailureDetail(error: Failure & { manualActionRequired: boolean }, now: UnixSeconds): string {
  if (error.manualActionRequired) return manualActionDetail(error.reason);
  return causeText(error, now)?.detail ?? reasonDetail(error.reason);
}

const VENDOR_CODES: readonly string[] = ["kiwoom_unavailable", "kiwoom_auth_failed"];
const VENDOR_REASONS: readonly (ApiErrorReason | null)[] = [
  "kiwoom_unreachable", "kiwoom_timeout", "kiwoom_error", "token_invalid", "auth_blocked", "auth_indeterminate",
  "issue_interval", "token_file", "business_rejected", "upstream_maintenance", "unknown_failure",
];

const VENDOR_MARK = /키움|한투|증권사|\b(?:ka|kt|kc|ks)\d{5}\b|HTTP|return_code|return_msg|\[\d{3,}/i;

const KNOWN_REJECTIONS: readonly (readonly [RegExp, string])[] = [
  [/장이 열리지 않는 날/, "장이 열리지 않는 날입니다"],
  [/매도할 잔고|보유하지 않은 종목/, "매도할 잔고가 부족합니다"],
  [/호가 ?단위/, "호가 단위에 맞지 않는 가격입니다"],
  [/가격 범위|제한폭|상한가|하한가/, "가격 제한폭을 벗어난 주문입니다"],
  [/수량 ?단위|주문 ?단위/, "주문 수량 단위가 맞지 않습니다"],
  [/거래 ?정지|매매 ?정지/, "거래가 정지된 종목입니다"],
  [/매도 ?가능 ?수량/, "매도 가능 수량을 넘었습니다"],
  [/(?:주문|매수) ?가능 ?수량/, "주문 가능 수량을 넘었습니다"],
  [/잔고 ?부족/, "잔고가 부족합니다"],
  [/(?:주문|매수) ?가능 ?(?:금액|금)|증거금|예수금|금액이 부족/, "주문 가능 금액이 부족합니다"],
  [/신용계좌 전용/, "신용계좌 전용 조회입니다"],
  [/거래소 구분/, "거래소 구분이 올바르지 않습니다"],
];

export function knownRejectionText(serverMessage: string): string | null {
  return KNOWN_REJECTIONS.find(([pattern]) => pattern.test(serverMessage))?.[1] ?? null;
}

export function isVendorFailure(error: Failure & { manualActionRequired: boolean }, serverMessage = ""): boolean {
  if (error.reason === "account_read_limit") return true;
  if (error.reason === "rate_limited") return VENDOR_MARK.test(serverMessage);
  return error.manualActionRequired || VENDOR_CODES.includes(error.code) || VENDOR_REASONS.includes(error.reason);
}

export function neutralFailureMessage(error: Failure & { manualActionRequired: boolean }, serverMessage = ""): string {
  if (error.manualActionRequired) return manualActionDetail(error.reason);
  const cause = causeText({ ...error, retryAt: null }, 0);
  if (cause) return `${cause.title}. ${cause.detail}`;
  if (error.reason === "business_rejected") return knownRejectionText(serverMessage) ?? "요청이 받아들여지지 않았습니다. 입력을 확인하세요";
  return reasonDetail(error.reason);
}

export function shownFailureDetail(error: Failure & { manualActionRequired: boolean; message: string }, now: UnixSeconds): string {
  return isVendorFailure(error, error.message) ? neutralFailureDetail(error, now) : error.message;
}

export function keptBarsLine(error: Failure, now: UnixSeconds, retrying = true): string {
  const wait = waitPhrase(error.retryAt, now);
  const tail = wait ? ` ${wait} 다시 시도하세요.` : "";
  const cause = failureCause(error);
  switch (cause) {
    case "upstream":
      return `새 봉을 잠시 받지 못해 보던 봉을 보여 드립니다. 실시간이 아닙니다.${tail}`;
    case "crowded":
      return `공용 조회가 몰려 새로 받지 못해 보던 봉을 보여 드립니다. 실시간이 아닙니다.${tail}`;
    case "account":
      return `요청이 잠시 많아 새로 받지 못해 보던 봉을 보여 드립니다. 실시간이 아닙니다.${retrying ? " 곧 다시 불러옵니다." : " 잠시 뒤 다시 시도하세요."}`;
    case "network":
      return "서버에 연결하지 못해 보던 봉을 보여 드립니다. 실시간이 아닙니다.";
    case "other":
      return "새로 받지 못해 보던 봉을 보여 드립니다. 실시간이 아닙니다.";
    default: {
      const _exhaustive: never = cause;
      return _exhaustive;
    }
  }
}

export const OUTAGE_PAUSE_CAP_SECONDS = 300;
export const OUTAGE_PAUSE_DEFAULT_SECONDS = 30;

const UPSTREAM_PATH_PREFIXES: readonly string[] = ["/api/quotes", "/api/bars", "/api/trading/", "/api/watch/micro", "/api/rankings", "/api/market-overview/", "/api/heatmap/board", "/api/premarket/"];

const LOCAL_TRADING_READ_PREFIXES: readonly string[] = ["/api/trading/commands", "/api/trading/auto-orders", "/api/trading/executions/history", "/api/trading/executions/forensics", "/api/trading/executions/context"];

export function isUpstreamPath(path: string, method = "GET"): boolean {
  if (method === "GET" && LOCAL_TRADING_READ_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;
  return UPSTREAM_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

export interface Outage {
  since: UnixSeconds;
  reportedAt: UnixSeconds;
  retryAt: UnixSeconds | null;
  saved: boolean;
  dismissed: boolean;
}

export function realtimeFlowing(connection: Connection, link: KiwoomLinkStatus | null, publicMode: boolean): boolean {
  if (publicMode || connection.socket !== "open") return false;
  return connection.status.realtime === "live" && (link === null || link.state === "connected");
}

export function outageBannerText(outage: Pick<Outage, "since" | "saved">, flowing: boolean): string {
  if (flowing) {
    const delayed = `일부 조회가 잠시 늦습니다(${formatKstClock(outage.since)}부터).`;
    const saved = outage.saved ? " 일부 차트는 저장된 자료입니다." : "";
    return `${delayed} 실시간 시세는 계속 들어옵니다.${saved} 주문·계좌 요청이 안 되면 잠시 뒤 다시 시도하세요`;
  }
  const head = `실시간 시세가 잠시 멈췄습니다(${formatKstClock(outage.since)}부터).`;
  return outage.saved ? `${head} 저장된 자료로 보여 드립니다. 실시간 호가·주문은 잠시 쉽니다` : `${head} 새 시세를 받지 못합니다. 실시간 호가·주문은 잠시 쉽니다`;
}

export function outageBannerDetail(outage: Pick<Outage, "retryAt">, now: UnixSeconds, flowing: boolean): string {
  const wait = waitPhrase(outage.retryAt, now);
  const next = wait ? ` 다음 확인은 ${wait}입니다.` : "";
  if (flowing) return `시세 조회와 주문·계좌 요청은 같은 통로를 써서 잠시 늦거나 받아지지 않을 수 있습니다. 받아지지 않은 주문은 자동으로 다시 보내지 않습니다.${next}`;
  return `새 시세를 받지 못하는 동안 이미 받은 봉은 그대로 보입니다. 시세가 다시 들어오면 칸의 다시 시도로 새로 받으세요.${next}`;
}

export function pauseDeadline(outage: Pick<Outage, "reportedAt" | "retryAt" | "saved" | "dismissed">): UnixSeconds | null {
  if (outage.dismissed) return null;
  const fallback = outage.saved ? OUTAGE_PAUSE_CAP_SECONDS : OUTAGE_PAUSE_DEFAULT_SECONDS;
  const wanted = outage.retryAt === null ? fallback : Math.max(0, outage.retryAt - outage.reportedAt);
  return outage.reportedAt + Math.min(wanted, OUTAGE_PAUSE_CAP_SECONDS);
}
