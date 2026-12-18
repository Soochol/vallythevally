import type { OpsBoardKind } from "../../api/generated/contract/OpsBoardKind";
import type { OpsCell } from "../../api/generated/contract/OpsCell";
import type { OpsReadClass } from "../../api/generated/contract/OpsReadClass";
import type { OpsSourcePhase } from "../../api/generated/contract/OpsSourcePhase";
import { ownEntry, type Tone } from "../collector-board/labels";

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

export function formatAgeSeconds(secs: number | null): string {
  if (secs === null || !Number.isFinite(secs)) return UNKNOWN_LABEL;
  return `${Math.max(0, Math.floor(secs))}초 전`;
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

export function formatUsdMicros(micros: number): string {
  if (!Number.isFinite(micros)) return UNKNOWN_LABEL;
  const dollars = micros / 1_000_000;
  return dollars < 0 ? `-$${Math.abs(dollars).toFixed(4)}` : `$${dollars.toFixed(4)}`;
}

export function formatFramesPerBatch(framesSent: number, batches: number): string {
  if (!Number.isFinite(framesSent) || !Number.isFinite(batches) || batches <= 0) return "—";
  return (framesSent / batches).toLocaleString("ko-KR", { maximumFractionDigits: 1 });
}
