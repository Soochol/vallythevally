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

export function formatBudgetMicros(micros: number): string {
  if (!Number.isFinite(micros)) return UNKNOWN_LABEL;
  return `$${(micros / MICROS_PER_DOLLAR).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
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
