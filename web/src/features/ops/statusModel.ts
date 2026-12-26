import type { OpsBoardKind } from "../../api/generated/contract/OpsBoardKind";
import type { OpsCell } from "../../api/generated/contract/OpsCell";
import type { OpsConnectionUse } from "../../api/generated/contract/OpsConnectionUse";
import type { OpsRealtimeLimits } from "../../api/generated/contract/OpsRealtimeLimits";
import type { OpsReadClass } from "../../api/generated/contract/OpsReadClass";
import type { OpsBoard } from "../../api/generated/contract/OpsBoard";
import type { OpsSourcePhase } from "../../api/generated/contract/OpsSourcePhase";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import { formatBarTime, formatKstClockSeconds } from "../../lib/time";
import { ownEntry, receivedAtIso, receivedAtText, type Tone } from "../collector-board/labels";
import { object } from "../../lib/josa";

export const UNKNOWN_LABEL = "알 수 없음";

export const AGE_WARN_SECS = {
  symbols: 86_400,
  snapshot_krx: 120,
  snapshot_combined: 120,
  snapshot_nxt: 120,
  rankings: 60,
  source_themes: 3_600,
  intraday_themes: 120,
  vi_events: 120,
  market_overview: 180,
  live_price: 60,
  screenerCopy: 86_400,
  upstream: 300,
} as const satisfies Readonly<Record<OpsBoardKind | "screenerCopy" | "upstream", number>>;

export const SOURCE_PHASE_META: Readonly<Record<OpsSourcePhase, { readonly label: string; readonly tone: Tone }>> = {
  up: { label: "정상", tone: "ok" },
  suspect: { label: "확인 중", tone: "warn" },
  outage: { label: "받지 못함", tone: "bad" },
  probing: { label: "확인 중", tone: "warn" },
  recovering: { label: "회복 중", tone: "warn" },
};

export const BOARD_KIND_LABEL: Readonly<Record<OpsBoardKind, string>> = {
  symbols: "종목 목록",
  snapshot_krx: "KRX 스냅샷",
  snapshot_combined: "통합 스냅샷",
  snapshot_nxt: "NXT 스냅샷",
  rankings: "순위",
  source_themes: "원천 테마",
  intraday_themes: "장중 테마",
  vi_events: "변동성 완화",
  market_overview: "시장 종합",
  live_price: "실시간 가격",
};

export const READ_CLASS_LABEL: Readonly<Record<OpsReadClass, string>> = {
  source: "시세 원천 조회",
  shared: "공용 자료 조회",
  pattern_search: "유사 패턴 검색",
  backtest: "백테스트",
  backtest_sweep: "백테스트 탐색",
  client_ip: "IP 요청 한도",
};

export interface AgeDisplay {
  readonly text: string;
  readonly warn: boolean;
}

export function ageSeconds(nowSecs: number, targetSecs: number | null): number | null {
  if (targetSecs === null || !Number.isFinite(nowSecs) || !Number.isFinite(targetSecs)) return null;
  return Math.max(0, Math.floor(nowSecs - targetSecs));
}

const DURATION_UNITS = [["일", 86_400], ["시간", 3_600], ["분", 60], ["초", 1]] as const;

export function durationText(secs: number): string {
  const total = Math.max(0, Math.floor(secs));
  const first = DURATION_UNITS.findIndex(([, size]) => total >= size);
  if (first === -1) return "0초";
  const [unit, size] = DURATION_UNITS[first]!;
  const lead = `${Math.floor(total / size)}${unit}`;
  const next = DURATION_UNITS[first + 1];
  if (next === undefined || unit === "분") return lead;
  const rest = Math.floor((total % size) / next[1]);
  return rest === 0 ? lead : `${lead} ${rest}${next[0]}`;
}

export function sameDayTimeText(target: number, now: number): string {
  if (receivedAtIso(target) === null || receivedAtIso(now) === null) return receivedAtText(target);
  return formatBarTime(target, "D") === formatBarTime(now, "D") ? formatKstClockSeconds(target) : receivedAtText(target);
}

export function formatAgeSeconds(secs: number | null): string {
  if (secs === null || !Number.isFinite(secs)) return UNKNOWN_LABEL;
  return `${durationText(secs)} 전`;
}

export function isAgeWarn(secs: number | null, thresholdSecs: number): boolean {
  return secs !== null && secs > thresholdSecs;
}

export function ageDisplay(nowSecs: number, targetSecs: number | null, thresholdSecs: number): AgeDisplay {
  const secs = ageSeconds(nowSecs, targetSecs);
  return {
    text: formatAgeSeconds(secs),
    warn: isAgeWarn(secs, thresholdSecs),
  };
}

export function formatCell<T>(cell: OpsCell<T>, format: (value: T) => string): string {
  if (cell.state === "unknown") return UNKNOWN_LABEL;
  return format(cell.value);
}

export function sourcePhaseMeta(phase: OpsSourcePhase): { readonly label: string; readonly tone: Tone } {
  return ownEntry(SOURCE_PHASE_META, phase) ?? { label: String(phase), tone: "idle" };
}

export function boardKindLabel(kind: OpsBoardKind): string {
  return ownEntry(BOARD_KIND_LABEL, kind) ?? String(kind);
}

export function boardWarnThreshold(kind: OpsBoardKind): number {
  return ownEntry(AGE_WARN_SECS, kind) ?? AGE_WARN_SECS.market_overview;
}

export function readClassLabel(readClass: OpsReadClass): string {
  return ownEntry(READ_CLASS_LABEL, readClass) ?? String(readClass);
}

export function formatCount(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString("ko-KR") : UNKNOWN_LABEL;
}

export function formatConnectionUse(cell: OpsCell<OpsConnectionUse>): string {
  return formatCell(cell, (value) => `${formatCount(value.connections)} / ${formatCount(value.limit)} · 거절 ${formatCount(value.rejected)}`);
}

export function parseRealtimeLimits(connectionsText: string, visitorsText: string, ceiling: number): OpsRealtimeLimits | null {
  if (!/^\d+$/.test(connectionsText) || !/^\d+$/.test(visitorsText)) return null;
  const maxConnections = Number(connectionsText);
  const maxVisitorConnections = Number(visitorsText);
  const allowed = maxVisitorConnections >= 1 && maxVisitorConnections < maxConnections && maxConnections <= ceiling;
  return allowed ? { maxConnections, maxVisitorConnections } : null;
}

export function realtimeLimitsRangeText(ceiling: number): string {
  return `방문자 몫은 1 이상이고 전체 상한보다 작아야 하며, 전체 상한은 ${formatCount(ceiling)}까지입니다`;
}

export function realtimeLimitsNote(saved: OpsRealtimeLimits | null, use: Pick<OpsStatus, "connections" | "visitors">): string | null {
  if (saved === null) return null;
  const differs = (cell: OpsCell<OpsConnectionUse>, chosen: number) => cell.state === "known" && cell.value.limit !== chosen;
  if (differs(use.connections, saved.maxConnections) || differs(use.visitors, saved.maxVisitorConnections)) return "아직 적용되지 않았습니다. 1분 안에 다시 적용합니다";
  if (use.connections.state === "unknown" || use.visitors.state === "unknown") return "적용됐는지 알 수 없습니다. 실시간 허브가 응답하면 저장한 값을 적용합니다";
  return null;
}

export function formatUsdMicros(micros: number): string {
  if (!Number.isFinite(micros)) return UNKNOWN_LABEL;
  const dollars = micros / 1_000_000;
  return dollars < 0 ? `-$${Math.abs(dollars).toFixed(4)}` : `$${dollars.toFixed(4)}`;
}

const MICROS_PER_DOLLAR = 1_000_000;

export function parseBudgetMicros(text: string, ceilingMicros: number): number | null {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text);
  if (match === null) return null;
  const micros = Number(`${match[1]}${(match[2] ?? "").padEnd(6, "0")}`);
  return micros >= 1 && micros <= ceilingMicros ? micros : null;
}

export function budgetInputText(micros: number): string {
  const fraction = String(micros % MICROS_PER_DOLLAR).padStart(6, "0").replace(/0+$/, "");
  const whole = String(Math.floor(micros / MICROS_PER_DOLLAR));
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

export function budgetRangeText(ceilingMicros: number): string {
  return `0보다 크고 ${budgetInputText(ceilingMicros)} 이하인 금액을 소수점 여섯 자리까지 입력하세요`;
}

export function formatBudgetMicros(micros: number): string {
  if (!Number.isFinite(micros)) return UNKNOWN_LABEL;
  return `$${(micros / MICROS_PER_DOLLAR).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}

export function assistSpendText(assist: OpsStatus["assist"]): string {
  const cost = formatCell(assist.today, (value) => formatUsdMicros(value.costMicros));
  return `오늘 비용 ${cost} / 하루 예산 ${formatCell(assist.dailyBudgetMicros, formatBudgetMicros)}`;
}

export function formatFramesPerBatch(framesSent: number, batches: number): string {
  if (!Number.isFinite(framesSent) || !Number.isFinite(batches) || batches <= 0) return "—";
  return (framesSent / batches).toLocaleString("ko-KR", { maximumFractionDigits: 1 });
}

const isBoardLate = (board: OpsBoard, now: number): boolean =>
  isAgeWarn(board.tradingSecsSince ?? ageSeconds(now, board.asOf), boardWarnThreshold(board.kind));

export const NO_TRADING_LABEL = "체결 없는 시간";

export function boardAgeDisplay(board: OpsBoard, now: number): AgeDisplay {
  const age = ageDisplay(now, board.asOf, boardWarnThreshold(board.kind));
  const warn = isBoardLate(board, now);
  return { text: age.warn && !warn ? `${age.text} · ${NO_TRADING_LABEL}` : age.text, warn };
}

export function lateBoardsFirst(boards: readonly OpsBoard[], now: number): readonly OpsBoard[] {
  return [...boards].sort((a, b) => Number(isBoardLate(b, now)) - Number(isBoardLate(a, now)));
}

export interface AttentionItem {
  readonly id: string;
  readonly title: string;
  readonly detail: string;
}

function lateDetail(target: number, now: number, thresholdSecs: number, onlyWhileTrading = false): string {
  return `마지막 자료 ${sameDayTimeText(target, now)} · ${formatAgeSeconds(ageSeconds(now, target))} · ${onlyWhileTrading ? "장중 " : ""}${object(durationText(thresholdSecs))} 넘으면 표시`;
}

export function attentionItems(status: OpsStatus): readonly AttentionItem[] {
  const { generatedAt: now, upstream, sharedData, screenerCopy, hub } = status;
  const items: AttentionItem[] = [];
  if (upstream.state === "known") {
    const { phase, observedAt } = upstream.value;
    const meta = sourcePhaseMeta(phase);
    if (meta.tone !== "ok") items.push({ id: "upstream-phase", title: "시세 원천이 정상이 아닙니다", detail: meta.label });
    if (ageDisplay(now, observedAt, AGE_WARN_SECS.upstream).warn) {
      items.push({ id: "upstream-age", title: "시세 원천 확인이 늦습니다", detail: lateDetail(observedAt, now, AGE_WARN_SECS.upstream) });
    }
  }
  if (sharedData.state === "known") {
    for (const board of sharedData.value) {
      if (board.asOf === null || !isBoardLate(board, now)) continue;
      items.push({ id: `board-${board.kind}`, title: `${boardKindLabel(board.kind)} 자료가 늦습니다`, detail: lateDetail(board.asOf, now, boardWarnThreshold(board.kind), board.tradingSecsSince != null) });
    }
  }
  if (screenerCopy.state === "known") {
    const { modifiedAt } = screenerCopy.value;
    if (modifiedAt !== null && ageDisplay(now, modifiedAt, AGE_WARN_SECS.screenerCopy).warn) {
      items.push({ id: "screener-copy", title: "스크리너 사본이 늦습니다", detail: lateDetail(modifiedAt, now, AGE_WARN_SECS.screenerCopy) });
    }
  }
  if (hub.state === "known") {
    const { framesDropped, tap } = hub.value;
    if (tap.interruptedStreams > 0) items.push({ id: "hub-streams", title: "실시간 스트림이 끊겼습니다", detail: `${formatCount(tap.interruptedStreams)}개` });
    if (framesDropped > 0) items.push({ id: "hub-dropped", title: "실시간 허브가 프레임을 건너뛰었습니다", detail: `${formatCount(framesDropped)}개` });
    if (!tap.planLoaded) items.push({ id: "hub-plan", title: "수신 계획이 적재되지 않았습니다", detail: "미적재" });
  }
  return items;
}

export function unknownCount(status: OpsStatus): number {
  const cells = [
    status.accounts.count, status.reads.queryLanes, status.reads.backtest, status.sharedData, status.screenerCopy,
    status.upstream, status.assist.dailyBudgetMicros, status.assist.today, status.assist.month, status.hub, status.connections, status.visitors,
  ];
  const boards = status.sharedData.state === "known" ? status.sharedData.value.filter((board) => board.asOf === null).length : 0;
  return cells.filter((cell) => cell.state === "unknown").length + boards;
}
