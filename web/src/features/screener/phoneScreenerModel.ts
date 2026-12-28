import type { BarField } from "../../api/generated/BarField";
import type { ExcludeKind } from "../../api/generated/ExcludeKind";
import type { KstDate } from "../../api/generated/KstDate";
import type { Market } from "../../api/generated/Market";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerRow } from "../../api/generated/ScreenerRow";
import {
  formatMillionWonCompact,
  formatSignedMillionWonCompact,
} from "../../lib/format";
import {
  BAND_LABEL,
  dayLabel,
  DIRECTION_LABEL,
  EXCLUDE_LABEL,
  excludedInOrder,
  EXTREME_LABEL,
  FIELD_LABEL,
  formatKstHm,
  isBarKind,
  isMinutePeriod,
  isRankColumn,
  MA_ORDER_LABEL,
  MARKET_LABEL,
  marketsInOrder,
  matchedDateText,
  NEW_HIGH_NAME,
  NEW_LOW_NAME,
  PERIOD_NAME,
  priceCompareClaim,
  QUOTE_TOTALS_MODE_LABEL,
  QUOTE_WALL_SIDE_LABEL,
  QUOTE_WALL_TEST_LABEL,
  RANK_LABEL,
  rankOf,
  SCREENER_COLUMN_LABEL,
  type ScreenerExtraColumn,
  SIDE_LABEL,
  UNIT,
} from "../../lib/screener";
import { customClaim } from "../../lib/customCondition";
import { customNameOf } from "../../lib/customDefinition";
import { clausesOf, type Grouped, JOIN_LABEL } from "../screen-dialog/clauses";
import { CHOICE_LABEL } from "../screen-dialog/ConditionFields";
import {
  type ConditionDraft,
  kindChoiceOf,
  MARKETS,
} from "../screen-dialog/screenForm";

const EMPTY_CONDITIONS_SUMMARY = "조건 없음 · 조건을 더해 보세요";

function cleanNumber(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  const normalized = trimmed.replaceAll(",", "");
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return trimmed;
  return parsed.toLocaleString("ko-KR", { maximumFractionDigits: 20 });
}

function formatRangeValue(min: string, max: string, unit: string): string {
  const lo = cleanNumber(min);
  const hi = cleanNumber(max);
  if (lo !== "" && hi !== "") return `${lo}~${hi}${unit}`;
  if (lo !== "") return `${lo}${unit} 이상`;
  if (hi !== "") return `${hi}${unit} 이하`;
  return "범위 미입력";
}

function fieldUnitCompact(field: BarField): string {
  switch (field) {
    case "traded_value":
      return "억";
    case "volume":
      return "주";
    case "open":
    case "high":
    case "low":
    case "close":
      return "원";
  }
}

function periodTag(line: ConditionDraft): string {
  if (!isBarKind(line.kind)) return "";
  if (line.period === "D") return "";
  return `${PERIOD_NAME[line.period]} `;
}

export function formatConditionLabel(line: ConditionDraft): string {
  if (line.kind === "new_high" && line.field !== "volume" && line.field !== "traded_value") {
    const n = cleanNumber(line.n);
    const unit = UNIT[line.period];
    return n !== "" ? `${periodTag(line)}${n}${unit} ${FIELD_LABEL[line.field]}` : CHOICE_LABEL[kindChoiceOf(line)];
  }
  if (line.kind === "new_low" && line.field !== "volume" && line.field !== "traded_value") {
    const n = cleanNumber(line.n);
    const unit = UNIT[line.period];
    return n !== "" ? `${periodTag(line)}${n}${unit} ${FIELD_LABEL[line.field]}` : CHOICE_LABEL[kindChoiceOf(line)];
  }
  if (line.kind === "value_range" && line.field === "traded_value") {
    return `${periodTag(line)}거래대금`;
  }
  if (line.kind === "value_range" && line.field === "volume") {
    return `${periodTag(line)}거래량`;
  }
  if (line.kind === "rank") {
    return RANK_LABEL[line.by];
  }
  if (line.kind === "custom_indicator") return `${periodTag(line)}${customNameOf(line.indicatorId) ?? CHOICE_LABEL.custom_indicator}`;
  const choice = kindChoiceOf(line);
  return `${periodTag(line)}${CHOICE_LABEL[choice]}`;
}

export function formatConditionValue(line: ConditionDraft): string {
  const unit = UNIT[line.period];
  switch (line.kind) {
    case "custom_indicator": {
      const against = line.against.kind === "value" ? { kind: "value" as const, value: Number(line.against.value.replaceAll(",", "")) } : line.against;
      const test = line.op === "holds" ? { kind: "holds" as const } : { kind: "compare" as const, op: line.op, against };
      return `${cleanNumber(line.recentBars) || "?"}봉 이내에 ${customClaim({ output: line.output, test })}`;
    }
    case "new_high": {
      if (line.field === "volume" || line.field === "traded_value") {
        const n = cleanNumber(line.n);
        return n !== "" ? `${n}${unit} ${NEW_HIGH_NAME[line.field]}` : NEW_HIGH_NAME[line.field];
      }
      return "돌파";
    }
    case "new_low": {
      if (line.field === "volume" || line.field === "traded_value") {
        const n = cleanNumber(line.n);
        return n !== "" ? `${n}${unit} ${NEW_LOW_NAME[line.field]}` : NEW_LOW_NAME[line.field];
      }
      return "신저가";
    }
    case "value_range": {
      const range = formatRangeValue(line.min, line.max, fieldUnitCompact(line.field));
      if (line.field === "traded_value" || line.field === "volume") return range;
      return `${FIELD_LABEL[line.field]} ${range}`;
    }
    case "change": {
      const back = cleanNumber(line.back);
      const range = formatRangeValue(line.minPct, line.maxPct, "%");
      return back !== "" ? `${back}${unit} 전 ${range}` : range;
    }
    case "near_extreme": {
      const n = cleanNumber(line.n);
      const pct = cleanNumber(line.withinPct);
      return `${n || "?"}${unit} ${EXTREME_LABEL[line.extreme]} ${pct || "?"}% 안`;
    }
    case "price_compare":
      return priceCompareClaim({ ...line, ago: cleanNumber(line.ago) || "?", pct: cleanNumber(line.pct) || "?" });
    case "surge": {
      const n = cleanNumber(line.n);
      const times = cleanNumber(line.times);
      return `${FIELD_LABEL[line.field]} ${n || "?"}${unit} ${times || "?"}배 이상`;
    }
    case "volume_percent": {
      const pct = cleanNumber(line.minPct);
      return `직전 대비 ${pct || "?"}% 이상`;
    }
    case "volume_pivot_breakout": {
      const n = cleanNumber(line.n);
      return `${n || "?"}${unit} 기준봉 돌파`;
    }
    case "ma_position": {
      const length = cleanNumber(line.length);
      return `${length || "?"}${unit}선 ${SIDE_LABEL[line.side]}`;
    }
    case "ma_alignment":
      return `${line.lengths.map(cleanNumber).join("·")} ${MA_ORDER_LABEL[line.order]}`;
    case "ma_cross": {
      const fast = line.fastLine === "close" ? "종가" : `${cleanNumber(line.fast)}선`;
      return `${fast}×${cleanNumber(line.slow)}선 ${DIRECTION_LABEL[line.direction]}`;
    }
    case "rsi": {
      if (line.test === "range") return formatRangeValue(line.min, line.max, "");
      return `${cleanNumber(line.value)} ${DIRECTION_LABEL[line.direction]}`;
    }
    case "macd": {
      if (line.test === "signal_cross") return `시그널 ${DIRECTION_LABEL[line.direction]}`;
      if (line.test === "zero_breakout") return `0선 ${DIRECTION_LABEL[line.direction]}`;
      return `시그널 ${SIDE_LABEL[line.side]}`;
    }
    case "stochastic": {
      if (line.test === "cross") return `%D ${DIRECTION_LABEL[line.direction]}`;
      return formatRangeValue(line.min, line.max, "");
    }
    case "bollinger": {
      if (line.test === "outside") return line.side === "above" ? "상단 위" : "하단 아래";
      return `${BAND_LABEL[line.band]} ${DIRECTION_LABEL[line.direction]}`;
    }
    case "ichimoku": {
      if (line.test === "cloud") return `구름 ${SIDE_LABEL[line.side]}`;
      return `전환선 ${DIRECTION_LABEL[line.direction]}`;
    }
    case "market_cap":
      return formatRangeValue(line.min, line.max, "억");
    case "program_net_buy":
    case "whale_net_buy": {
      const days = cleanNumber(line.days);
      const range = formatRangeValue(line.minMillionWon, line.maxMillionWon, "백만");
      return days !== "" ? `${days}일 ${range}` : range;
    }
    case "vi_triggered": {
      const days = cleanNumber(line.days);
      const count = cleanNumber(line.minCount);
      return `${days || "?"}일 ${count || "?"}회 이상`;
    }
    case "rank": {
      const within = cleanNumber(line.within);
      return `${within || "?"}위 안`;
    }
    case "quote_wall":
      return `${QUOTE_WALL_SIDE_LABEL[line.side]} ${QUOTE_WALL_TEST_LABEL[line.test]}`;
    case "quote_totals":
      return QUOTE_TOTALS_MODE_LABEL[line.mode];
    case "quote_ratio": {
      const base =
        line.test === "range"
          ? formatRangeValue(line.min, line.max, "배")
          : `${cleanNumber(line.value)}배 ${DIRECTION_LABEL[line.direction]}`;
      const streak = line.streakEnabled ? cleanNumber(line.streak) : "";
      return streak !== "" ? `${base} · ${streak}봉 연속` : base;
    }
  }
}

export function formatConditionInline(line: ConditionDraft): string {
  const label = formatConditionLabel(line);
  const value = formatConditionValue(line);
  return `${label} ${value}`.trim();
}

export function summarizeConditionsLine(draft: Grouped): string {
  if (draft.conditions.length === 0) return EMPTY_CONDITIONS_SUMMARY;
  const clauses = clausesOf(draft);
  if (clauses.length === draft.conditions.length) return draft.conditions.map(formatConditionInline).join(", ");
  return clauses
    .map((clause) => {
      const said = clause.map(formatConditionInline).join(` ${JOIN_LABEL.or} `);
      return clause.length > 1 && clauses.length > 1 ? `(${said})` : said;
    })
    .join(` ${JOIN_LABEL.and} `);
}

export function formatMarketsSummary(markets: readonly Market[]): string {
  if (markets.length === 0 || markets.length === MARKETS.length) {
    return MARKETS.map((market) => MARKET_LABEL[market]).join(", ");
  }
  return marketsInOrder(markets)
    .map((market) => MARKET_LABEL[market])
    .join(", ");
}

export function formatExcludeSummary(exclude: readonly ExcludeKind[]): string {
  if (exclude.length === 0) return "없음";
  const ordered = excludedInOrder(exclude);
  if (ordered.length <= 2) {
    return ordered.map((kind) => EXCLUDE_LABEL[kind]).join(", ");
  }
  return `${EXCLUDE_LABEL[ordered[0]!]}, ${EXCLUDE_LABEL[ordered[1]!]} 외 ${ordered.length - 2}`;
}

export function formatScreenerRowSubtext(
  row: ScreenerRow,
  screen: Screen,
  activeExtra: readonly ScreenerExtraColumn[],
  asOf: KstDate,
): string | null {
  const parts: string[] = [];
  for (const col of activeExtra) {
    if (isRankColumn(col)) {
      const rank = rankOf(row, col);
      if (rank !== undefined) {
        parts.push(`${SCREENER_COLUMN_LABEL[col]} ${rank.toLocaleString("ko-KR")}위`);
      }
      continue;
    }
    if (col === "tradedMillionWon") {
      if (row.tradedMillionWon !== undefined) {
        parts.push(`거래대금 ${formatMillionWonCompact(row.tradedMillionWon)}`);
      }
      continue;
    }
    if (col === "programNetMillionWon") {
      if (row.programNetMillionWon !== undefined) {
        parts.push(`프로그램 ${formatSignedMillionWonCompact(row.programNetMillionWon)}`);
      }
      continue;
    }
    if (col === "whaleNetMillionWon") {
      if (row.whaleNetMillionWon !== undefined) {
        parts.push(`고래 ${formatSignedMillionWonCompact(row.whaleNetMillionWon)}`);
      }
      continue;
    }
    if (col === "viCount") {
      if (row.viCount !== undefined) {
        parts.push(`VI ${row.viCount.toLocaleString("ko-KR")}회`);
      }
      continue;
    }
    if (col === "matchedDate") {
      const matched = matchedDateText(screen, row.matchedDate, asOf, row.matchedAt);
      const prefix = screen.conditions.some((c) => "period" in c && isMinutePeriod(c.period)) ? "기준 봉" : "기준일";
      parts.push(`${prefix} ${matched.text}`);
    }
  }

  if (parts.length > 0) return parts.join(" · ");
  if (row.tradedMillionWon !== undefined) {
    return `거래대금 ${formatMillionWonCompact(row.tradedMillionWon)}`;
  }
  return null;
}

export function formatResultTimestamp(result: ScreenerResult): string {
  if (result.collectionCompletedAt > 0) {
    return `${formatKstHm(result.collectionCompletedAt)} 기준`;
  }
  return `${dayLabel(result.asOf, result.asOf)} 기준`;
}

export function previewButtonLabel({
  loading,
  saving,
  count,
  fallback = "결과 보기",
}: {
  readonly loading: boolean;
  readonly saving: boolean;
  readonly count: number | null;
  readonly fallback?: string;
}): string {
  if (saving) return "저장 중…";
  if (loading) return "계산 중…";
  if (count !== null) return `${count.toLocaleString("ko-KR")}종목 보기`;
  return fallback;
}
