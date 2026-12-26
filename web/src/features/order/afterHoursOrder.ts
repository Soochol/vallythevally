import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatPrice } from "../../lib/format";
import { afterHoursWindows, DEFAULT_TRADING_HOURS, secondOfKstDay, type TradingHours } from "../../lib/marketSession";
import { priceKindSupported } from "../../orders/order/orderCapabilities";
import { topic } from "../../lib/josa";

export const clockText = (second: number): string =>
  `${String(Math.floor(second / 3600)).padStart(2, "0")}:${String(Math.floor((second % 3600) / 60)).padStart(2, "0")}`;

interface AfterHoursSessionMeta {
  readonly lead: string;
  readonly name: string;
  readonly basis: string;
}

const AFTER_HOURS_SESSION_META: Readonly<Record<AfterHoursSession, AfterHoursSessionMeta>> = {
  pre: {
    lead: "장전",
    name: "장전 시간외",
    basis: "전일 종가",
  },
  post: {
    lead: "장후",
    name: "장후 시간외",
    basis: "당일 종가",
  },
};

export interface AfterHoursOrderRule extends AfterHoursSessionMeta {
  readonly from: number;
  readonly until: number;
  readonly fillsFrom: number | null;
}

export function afterHoursOrderRules(hours: TradingHours = DEFAULT_TRADING_HOURS): Readonly<Record<AfterHoursSession, AfterHoursOrderRule>> {
  const windows = afterHoursWindows(hours);
  return {
    pre: {
      ...AFTER_HOURS_SESSION_META.pre,
      from: windows.preFrom,
      until: windows.preUntil,
      fillsFrom: null,
    },
    post: {
      ...AFTER_HOURS_SESSION_META.post,
      from: windows.postFrom,
      until: windows.postUntil,
      fillsFrom: windows.postFillsFrom,
    },
  };
}

export const AFTER_HOURS_ORDER_RULES: Readonly<Record<AfterHoursSession, AfterHoursOrderRule>> = afterHoursOrderRules();

const SESSIONS: readonly AfterHoursSession[] = ["pre", "post"];

export const UNSUPPORTED_AFTER_HOURS_TEXT = "이 계좌는 시간외 종가 주문을 지원하지 않습니다";

const NEXT_DAY_OPENS_TEXT = `다음 거래일 ${clockText(AFTER_HOURS_ORDER_RULES.pre.from)} ${AFTER_HOURS_SESSION_META.pre.name}에 열립니다`;

export type AfterHoursOrderGate =
  | { readonly kind: "open"; readonly session: AfterHoursSession; readonly fillsFrom: string | null; readonly until: string }
  | { readonly kind: "closed"; readonly reason: "unsupported" | "hours"; readonly title: string };

export interface AfterHoursOrderGateInput {
  readonly now: UnixSeconds;
  readonly closedToday: boolean;
  readonly capabilities: TradingCapabilities;
  readonly hours?: TradingHours;
}

function opensText(second: number, rules: Readonly<Record<AfterHoursSession, AfterHoursOrderRule>>): string {
  const next = SESSIONS.map((session) => rules[session]).find((rule) => second < rule.from);
  if (next === undefined) return NEXT_DAY_OPENS_TEXT;
  return `${topic(next.name)} ${clockText(next.from)}에 열립니다 (${clockText(next.from)}~${clockText(next.until)})`;
}

export function afterHoursOrderGate({ now, closedToday, capabilities, hours = DEFAULT_TRADING_HOURS }: AfterHoursOrderGateInput): AfterHoursOrderGate {
  if (!priceKindSupported(capabilities, "after_hours_close")) return { kind: "closed", reason: "unsupported", title: UNSUPPORTED_AFTER_HOURS_TEXT };
  if (closedToday) return { kind: "closed", reason: "hours", title: `휴장일에는 낼 수 없습니다 · ${NEXT_DAY_OPENS_TEXT}` };
  const rules = afterHoursOrderRules(hours);
  const second = secondOfKstDay(now);
  const session = SESSIONS.find((candidate) => second >= rules[candidate].from && second < rules[candidate].until);
  if (session === undefined) return { kind: "closed", reason: "hours", title: opensText(second, rules) };
  const rule = rules[session];
  return { kind: "open", session, fillsFrom: rule.fillsFrom !== null && second < rule.fillsFrom ? clockText(rule.fillsFrom) : null, until: clockText(rule.until) };
}

export const afterHoursName = (session: AfterHoursSession): string => AFTER_HOURS_SESSION_META[session].name;

export const afterHoursBasis = (session: AfterHoursSession): string => AFTER_HOURS_SESSION_META[session].basis;

export interface CloseSources {
  readonly previousClose: number | null;
  readonly krxClose: number | null;
}

export function closePriceOf(session: AfterHoursSession, { previousClose, krxClose }: CloseSources): number | null {
  const close = session === "pre" ? previousClose : krxClose;
  return close !== null && close > 0 ? close : null;
}

export const afterHoursTypeHint = (gate: Extract<AfterHoursOrderGate, { kind: "open" }>): string =>
  `${AFTER_HOURS_SESSION_META[gate.session].lead} · ${gate.fillsFrom === null ? `${gate.until}까지` : `${gate.fillsFrom} 체결 시작`}`;

export const afterHoursPriceHint = (session: AfterHoursSession): string => `${AFTER_HOURS_SESSION_META[session].basis} · KRX`;

export const afterHoursHintOf = (gate: AfterHoursOrderGate): string => (gate.kind === "open" ? afterHoursTypeHint(gate) : gate.title);

export const afterHoursTypeTitle = (gate: AfterHoursOrderGate): string =>
  gate.kind === "open" ? `${afterHoursName(gate.session)} 종가 주문 · ${gate.until}까지` : gate.title;

export const afterHoursButtonText = (session: AfterHoursSession, sideText: string, quantity: number, amount: number): string =>
  `${afterHoursName(session)} ${sideText} ${quantity.toLocaleString("ko-KR")}주 · ${amount.toLocaleString("ko-KR")}원`;

export interface AfterHoursQuantityReference {
  readonly price: number | null;
  readonly closeBasis: string | null;
}

export interface AfterHoursQuantityReferenceInput {
  readonly afterHoursView: boolean;
  readonly gate: AfterHoursOrderGate;
  readonly closes: CloseSources;
  readonly currentPrice: number | null;
}

export function afterHoursQuantityReference({ afterHoursView, gate, closes, currentPrice }: AfterHoursQuantityReferenceInput): AfterHoursQuantityReference {
  if (afterHoursView && gate.kind === "open") {
    const close = closePriceOf(gate.session, closes);
    if (close !== null) return { price: close, closeBasis: afterHoursBasis(gate.session) };
  }
  return { price: currentPrice, closeBasis: null };
}

export interface AfterHoursPlacement {
  readonly session: AfterHoursSession;
  readonly closePrice: number | null;
  readonly fillsFrom: string | null;
  readonly routeNote: string | null;
}

export function afterHoursAcceptedText(sideText: string, quantity: number, { session, closePrice, fillsFrom, routeNote }: AfterHoursPlacement): string {
  const parts = [
    `${afterHoursName(session)} ${sideText} ${quantity.toLocaleString("ko-KR")}주 접수`,
    closePrice === null ? null : `${afterHoursBasis(session)} ${formatPrice(closePrice, false)}원`,
    routeNote,
    fillsFrom === null ? null : `${fillsFrom}부터 체결`,
  ];
  return parts.filter((part) => part !== null).join(" · ");
}
