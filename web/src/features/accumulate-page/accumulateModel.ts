import type { AccumulateBasis } from "../../api/generated/AccumulateBasis";
import type { AccumulateCycle } from "../../api/generated/AccumulateCycle";
import type { AccumulateOrderKind } from "../../api/generated/AccumulateOrderKind";
import type { AccumulateOutcome } from "../../api/generated/AccumulateOutcome";
import type { AccumulateRule } from "../../api/generated/AccumulateRule";
import type { AccumulateCycle as ContractCycle } from "../../api/generated/contract/AccumulateCycle";
import type { AccumulateRule as ContractRule } from "../../api/generated/contract/AccumulateRule";
import type { AccumulateRuleInput } from "../../api/generated/AccumulateRuleInput";
import type { AccumulateRuleMode } from "../../api/generated/AccumulateRuleMode";
import type { AccumulateRun } from "../../api/generated/AccumulateRun";
import type { AccumulateSkipReason } from "../../api/generated/AccumulateSkipReason";
import type { AccumulateWeekday } from "../../api/generated/AccumulateWeekday";
import type { OrdersAccount } from "../../api/generated/OrdersAccount";
import type { PriceKind } from "../../api/generated/contract/profile/PriceKind";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import { endsWithFinalConsonant, toward } from "../../lib/josa";
import { priceKindSupported } from "../../gateway/order/orderCapabilities";
import { BROKERS } from "../../lib/brokers";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const KOREAN_WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

export const MIN_AT_MINUTE = 545;
export const MAX_AT_MINUTE = 915;
export const MIN_AMOUNT_WON = 1000;

export const WEEKDAY_ORDER: readonly AccumulateWeekday[] = ["mon", "tue", "wed", "thu", "fri"];

export const WEEKDAY_LABEL: Readonly<Record<AccumulateWeekday, string>> = {
  mon: "월",
  tue: "화",
  wed: "수",
  thu: "목",
  fri: "금",
};

export const ORDER_KIND_LABEL: Readonly<Record<AccumulateOrderKind, string>> = {
  market: "시장가",
  limit_current: "현재가 지정가",
  best_limit: "최유리 지정가",
};

const ORDER_KIND_ORDER: readonly AccumulateOrderKind[] = ["market", "limit_current", "best_limit"];
const PRICE_KIND_OF_ORDER_KIND: Readonly<Record<AccumulateOrderKind, PriceKind>> = { market: "market", limit_current: "limit", best_limit: "best_limit" };
const ORDER_KIND_FALLBACK_ORDER: readonly AccumulateOrderKind[] = ["limit_current", "market", "best_limit"];

export const orderKindSupported = (capabilities: TradingCapabilities, kind: AccumulateOrderKind): boolean => priceKindSupported(capabilities, PRICE_KIND_OF_ORDER_KIND[kind]);

export const UNSUPPORTED_ORDER_KIND_HINT = "이 계좌는 이 호가 방식을 지원하지 않아 실행 때 건너뜁니다";

export const orderKindChoices = (capabilities: TradingCapabilities, current: AccumulateOrderKind): readonly { kind: AccumulateOrderKind; supported: boolean }[] =>
  ORDER_KIND_ORDER.map((kind) => ({ kind, supported: orderKindSupported(capabilities, kind) })).filter((choice) => choice.supported || choice.kind === current);

export function settleOrderKind(capabilities: TradingCapabilities, wanted: AccumulateOrderKind, _broker: OrdersAccount["broker"]): { kind: AccumulateOrderKind; notice: string | null } {
  if (orderKindSupported(capabilities, wanted)) return { kind: wanted, notice: null };
  const kind = ORDER_KIND_FALLBACK_ORDER.find((candidate) => orderKindSupported(capabilities, candidate));
  if (kind === undefined) return { kind: wanted, notice: null };
  const lost = ORDER_KIND_LABEL[wanted];
  return { kind, notice: `이 계좌는 ${lost}${endsWithFinalConsonant(lost) ? "을" : "를"} 지원하지 않아 ${ORDER_KIND_LABEL[kind]}로 바꿨습니다` };
}

export const OUTCOME_LABEL: Readonly<Record<AccumulateOutcome, string>> = {
  pending: "접수 중",
  filled: "체결",
  dry_run: "모의",
  skipped: "스킵",
  failed: "실패",
};

export const OUTCOME_FILTER_ITEMS: readonly { value: "all" | AccumulateOutcome; label: string }[] = [
  { value: "all", label: "전체" },
  { value: "filled", label: "체결" },
  { value: "dry_run", label: "모의" },
  { value: "skipped", label: "스킵" },
  { value: "failed", label: "실패" },
];

export const SKIP_REASON_LABEL: Readonly<Record<AccumulateSkipReason, string>> = {
  paused: "전체 일시정지",
  account_unavailable: "계좌 미연결·주문 사용 꺼짐",
  halted: "거래정지",
  vi_active: "VI 발동 중",
  no_price: "현재가를 얻지 못함",
  over_price_cap: "매수 상한가 초과",
  under_one_share: "1주 미만 예산",
  over_daily_limit: "일일 한도 초과",
  needs_confirmation: "고액 확인 기준 초과",
  insufficient_cash: "예수금 부족",
  unfilled: "장 마감까지 미체결",
  missed: "예정 시각에 서버가 꺼져 있었음",
  live_not_ready: "실주문 준비 안 됨",
  broker_rejected: "증권사 주문 거절",
  unknown_outcome: "증권사 응답 불명 (조회로 대조 필요)",
};

export interface RuleDraft {
  code: string;
  symbolName: string;
  accountRef: string;
  mode: AccumulateRuleMode;
  basis: AccumulateBasis;
  amountWon: number;
  quantity: number;
  carryEnabled: boolean;
  cycle: AccumulateCycle;
  weekdays: AccumulateWeekday[];
  monthDay: number | null;
  timeText: string;
  orderKind: AccumulateOrderKind;
  priceCapText: string;
  enabled: boolean;
}

export function formatWon(value: number): string {
  return Math.round(value).toLocaleString("ko-KR");
}

export function formatMinute(atMinute: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.trunc(atMinute)));
  const hh = String(Math.floor(clamped / 60)).padStart(2, "0");
  const mm = String(clamped % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function parseTimeToMinute(timeText: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(timeText.trim());
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

function kstParts(unixSec: number) {
  const d = new Date(unixSec * 1000 + KST_OFFSET_MS);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    dow: d.getUTCDay(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

export function formatNextRunDateTime(unixSec: number | null, paused: boolean): string {
  if (paused) return "일시정지 중";
  if (unixSec === null) return "없음";
  const p = kstParts(unixSec);
  const hh = String(p.hour).padStart(2, "0");
  const mm = String(p.minute).padStart(2, "0");
  return `${p.month}/${p.day}(${KOREAN_WEEKDAYS[p.dow]}) ${hh}:${mm}`;
}

export function formatNextRunDay(unixSec: number | null, enabled: boolean, paused: boolean): string {
  if (!enabled || paused || unixSec === null) return "—";
  const p = kstParts(unixSec);
  return `${p.month}/${p.day}(${KOREAN_WEEKDAYS[p.dow]})`;
}

export function formatRunTimestamp(unixSec: number): string {
  const p = kstParts(unixSec);
  const mo = String(p.month).padStart(2, "0");
  const da = String(p.day).padStart(2, "0");
  const hh = String(p.hour).padStart(2, "0");
  const mm = String(p.minute).padStart(2, "0");
  return `${p.year}-${mo}-${da} ${hh}:${mm}`;
}

export function sortWeekdays(days: readonly AccumulateWeekday[]): AccumulateWeekday[] {
  const set = new Set(days);
  return WEEKDAY_ORDER.filter((day) => set.has(day));
}

export function formatCycle(rule: Pick<AccumulateRule, "cycle" | "weekdays" | "monthDay" | "atMinute">): string {
  const time = formatMinute(rule.atMinute);
  if (rule.cycle === "daily") return `매 영업일 ${time}`;
  if (rule.cycle === "weekly") {
    const names = sortWeekdays(rule.weekdays).map((day) => WEEKDAY_LABEL[day]).join("·");
    return `매주 ${names || "요일 미선택"} ${time}`;
  }
  const dayLabel = rule.monthDay === null ? "말일" : `${rule.monthDay}일`;
  return `매월 ${dayLabel} ${time}`;
}

export function formatBasis(rule: Pick<AccumulateRule, "basis" | "amountWon" | "quantity">): string {
  return rule.basis === "amount" ? `${formatWon(rule.amountWon)}원씩` : `${formatWon(rule.quantity)}주씩`;
}

export function brokerLabel(broker: OrdersAccount["broker"]): string {
  return BROKERS[broker].shortName;
}

export function accountValueOf(account: OrdersAccount): string {
  return account.accountRef ?? account.keyId;
}

export function accountLabel(account: OrdersAccount): string {
  const broker = brokerLabel(account.broker);
  const trimmed = account.alias.trim();
  const base = trimmed !== "" && trimmed !== broker ? trimmed : broker;
  return account.accountTail ? `${base} ··${account.accountTail}` : base;
}

export function findAccountByRef(accounts: readonly OrdersAccount[], accountRef: string): OrdersAccount | undefined {
  return accounts.find((account) => account.accountRef === accountRef || account.keyId === accountRef);
}

export function canonicalAccountRef(accounts: readonly OrdersAccount[], accountRef: string): string {
  const matched = findAccountByRef(accounts, accountRef);
  return matched?.accountRef ?? accountRef;
}

export function isAccountOrderReady(account: OrdersAccount | undefined): boolean {
  return account !== undefined && account.state === "on" && account.accountRef !== null;
}

export function hasAnyOrderReadyAccount(accounts: readonly OrdersAccount[]): boolean {
  return accounts.some(isAccountOrderReady);
}

export function computeReturnRate(
  totalQuantity: number,
  totalCostWon: number,
  currentPriceWon: number | null,
): { avgWon: number | null; returnPct: number | null } {
  if (totalQuantity <= 0 || totalCostWon <= 0) return { avgWon: null, returnPct: null };
  const avgWon = totalCostWon / totalQuantity;
  if (currentPriceWon === null || currentPriceWon <= 0) return { avgWon, returnPct: null };
  return { avgWon, returnPct: (currentPriceWon / avgWon - 1) * 100 };
}

export function pickUpcomingRule(rules: readonly AccumulateRule[]): AccumulateRule | null {
  let best: AccumulateRule | null = null;
  for (const rule of rules) {
    if (!rule.enabled || rule.nextRunAt === null) continue;
    if (best === null || rule.nextRunAt < best.nextRunAt!) best = rule;
  }
  return best;
}

export function computeMonthDryRunWon(runs: readonly AccumulateRun[], nowMs: number): number {
  const nowParts = kstParts(Math.floor(nowMs / 1000));
  const prefix = `${nowParts.year}-${String(nowParts.month).padStart(2, "0")}`;
  let sum = 0;
  for (const run of runs) {
    if (run.outcome === "dry_run" && run.trigger === "scheduled" && run.tradingDay.startsWith(prefix)) {
      sum += run.amountWon;
    }
  }
  return sum;
}

export function defaultAccountRef(accounts: readonly OrdersAccount[]): string {
  const ready = accounts.find(isAccountOrderReady);
  if (ready) return accountValueOf(ready);
  const first = accounts[0];
  return first ? accountValueOf(first) : "";
}

export function createEmptyDraft(accounts: readonly OrdersAccount[]): RuleDraft {
  return {
    code: "",
    symbolName: "",
    accountRef: defaultAccountRef(accounts),
    mode: "dry_run",
    basis: "amount",
    amountWon: 100_000,
    quantity: 1,
    carryEnabled: true,
    cycle: "weekly",
    weekdays: ["mon"],
    monthDay: 1,
    timeText: "09:05",
    orderKind: "market",
    priceCapText: "",
    enabled: true,
  };
}

export function draftFromRule(rule: AccumulateRule, accounts: readonly OrdersAccount[] = []): RuleDraft {
  return {
    code: rule.code,
    symbolName: rule.symbolName ?? rule.code,
    accountRef: canonicalAccountRef(accounts, rule.accountRef),
    mode: rule.mode,
    basis: rule.basis,
    amountWon: rule.amountWon > 0 ? rule.amountWon : 100_000,
    quantity: rule.quantity > 0 ? rule.quantity : 1,
    carryEnabled: rule.carryEnabled,
    cycle: rule.cycle,
    weekdays: sortWeekdays(rule.weekdays),
    monthDay: rule.monthDay,
    timeText: formatMinute(rule.atMinute),
    orderKind: rule.orderKind,
    priceCapText: rule.priceCapWon !== null ? String(rule.priceCapWon) : "",
    enabled: rule.enabled,
  };
}

export function parsePriceCap(text: string): { ok: true; value: number | null } | { ok: false } {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: null };
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return { ok: false };
  return { ok: true, value: parsed };
}

export function validateRuleDraft(draft: RuleDraft): string | null {
  if (!/^[0-9A-Za-z]{6}$/.test(draft.code.trim())) return "국내 주식·ETF 종목을 고르세요";
  if (draft.accountRef.trim() === "") return "실행 계좌가 없습니다. 시스템 설정에서 계좌를 연결하세요";
  if (draft.basis === "amount") {
    if (!Number.isFinite(draft.amountWon) || !Number.isInteger(draft.amountWon) || draft.amountWon < MIN_AMOUNT_WON) {
      return "회차당 금액은 1,000원 이상이어야 합니다";
    }
  } else {
    if (!Number.isFinite(draft.quantity) || !Number.isInteger(draft.quantity) || draft.quantity < 1) {
      return "회차당 수량은 1주 이상이어야 합니다";
    }
  }
  if (draft.cycle === "weekly" && draft.weekdays.length === 0) return "요일을 하나 이상 고르세요";
  if (draft.cycle === "monthly" && draft.monthDay !== null) {
    if (!Number.isInteger(draft.monthDay) || draft.monthDay < 1 || draft.monthDay > 28) {
      return "매월 실행일은 1~28일 또는 말일이어야 합니다";
    }
  }
  const minute = parseTimeToMinute(draft.timeText);
  if (minute === null || minute < MIN_AT_MINUTE || minute > MAX_AT_MINUTE) {
    return "실행 시각은 09:05~15:15 사이여야 합니다";
  }
  const cap = parsePriceCap(draft.priceCapText);
  if (!cap.ok) return "매수 상한가는 1원 이상 정수여야 합니다";
  return null;
}

export function draftToRuleInput(draft: RuleDraft, options: { includeMode: boolean; confirmLive: boolean }): AccumulateRuleInput {
  const atMinute = parseTimeToMinute(draft.timeText) ?? MIN_AT_MINUTE;
  const cap = parsePriceCap(draft.priceCapText);
  const base: AccumulateRuleInput = {
    code: draft.code.trim().toUpperCase(),
    accountRef: draft.accountRef.trim(),
    confirmLive: options.confirmLive,
    basis: draft.basis,
    amountWon: draft.basis === "amount" ? draft.amountWon : undefined,
    quantity: draft.basis === "quantity" ? draft.quantity : undefined,
    carryEnabled: draft.basis === "amount" ? draft.carryEnabled : false,
    cycle: draft.cycle,
    weekdays: draft.cycle === "weekly" ? sortWeekdays(draft.weekdays) : [],
    monthDay: draft.cycle === "monthly" ? draft.monthDay : null,
    atMinute,
    orderKind: draft.orderKind,
    priceCapWon: cap.ok ? cap.value : null,
    enabled: draft.enabled,
  };
  if (options.includeMode) base.mode = draft.mode;
  return base;
}

export function ruleToUpdateInput(rule: AccumulateRule, patch: Partial<Pick<AccumulateRule, "enabled" | "accountRef">>): AccumulateRuleInput {
  return {
    code: rule.code,
    accountRef: patch.accountRef ?? rule.accountRef,
    confirmLive: false,
    basis: rule.basis,
    amountWon: rule.basis === "amount" ? rule.amountWon : undefined,
    quantity: rule.basis === "quantity" ? rule.quantity : undefined,
    carryEnabled: rule.basis === "amount" ? rule.carryEnabled : false,
    cycle: rule.cycle,
    weekdays: rule.cycle === "weekly" ? sortWeekdays(rule.weekdays) : [],
    monthDay: rule.cycle === "monthly" ? rule.monthDay : null,
    atMinute: rule.atMinute,
    orderKind: rule.orderKind,
    priceCapWon: rule.priceCapWon,
    enabled: patch.enabled ?? rule.enabled,
  };
}

export function buildRulePreview(draft: RuleDraft, currentPriceWon: number | null): string {
  const targetName = draft.symbolName.trim() || draft.code.trim() || "종목";
  const objParticle = endsWithFinalConsonant(targetName) ? "을" : "를";
  const atMinute = parseTimeToMinute(draft.timeText) ?? MIN_AT_MINUTE;
  const cycle = formatCycle({
    cycle: draft.cycle,
    weekdays: draft.weekdays,
    monthDay: draft.monthDay,
    atMinute,
  });
  let per: string;
  if (draft.basis === "amount") {
    const amount = Number.isFinite(draft.amountWon) ? draft.amountWon : 0;
    const estQty = currentPriceWon !== null && currentPriceWon > 0 ? Math.floor(amount / currentPriceWon) : null;
    per = estQty !== null ? `${formatWon(amount)}원(지금 가격으로 약 ${formatWon(estQty)}주)` : `${formatWon(amount)}원`;
  } else {
    const qty = Number.isFinite(draft.quantity) ? draft.quantity : 0;
    const estWon = currentPriceWon !== null && currentPriceWon > 0 ? qty * currentPriceWon : null;
    per = estWon !== null ? `${formatWon(qty)}주(약 ${formatWon(estWon)}원)` : `${formatWon(qty)}주`;
  }
  const order = toward(ORDER_KIND_LABEL[draft.orderKind]);
  const verb = draft.mode === "live" ? "삽니다." : "사는 것으로 모의 기록합니다.";
  return `${cycle}에 ${targetName}${objParticle} ${per}씩 ${order} ${verb}`;
}

export const minuteText = (minute: number) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

export function cycleText(cycle: ContractCycle): string {
  switch (cycle.kind) {
    case "daily":
      return "매일";
    case "weekly":
      return `매주 ${WEEKDAY_ORDER.map((day) => WEEKDAY_LABEL[day]).filter((_, index) => (cycle.weekdays & (1 << index)) !== 0).join("·")}`;
    case "monthly":
      return cycle.day === null ? "매월 말일" : `매월 ${cycle.day}일`;
  }
}

export const basisText = (rule: ContractRule) => (rule.basis.kind === "amount" ? `${rule.basis.won.toLocaleString("ko-KR")}원` : `${rule.basis.shares}주`);
