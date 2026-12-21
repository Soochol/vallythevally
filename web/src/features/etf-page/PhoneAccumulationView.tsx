import type { EtfAccumulationDirection } from "../../api/generated/EtfAccumulationDirection";
import type { EtfAccumulationRow } from "../../api/generated/EtfAccumulationRow";
import type { EtfAccumulationStyle } from "../../api/generated/EtfAccumulationStyle";
import type { SegmentedOption } from "../ui/Segmented";
import { Failure, Loading, Notice } from "./EtfStates";
import { MaMarks } from "./HoldingsTable";
import { type AccumulationCondition, formatMedianRealChange } from "./etfModel";
import {
  DEFAULT_ACCUMULATION_STATE,
  type AccumulationUrlState,
  type AccumulationWindowOption,
} from "./etfUrlState";
import { rowEdgeCount, rowEtfCount } from "./radarLayout";

export const DIRECTION_CHOICES: readonly SegmentedOption<EtfAccumulationDirection>[] = [
  { value: "buy", label: "동시 매수" },
  { value: "sell", label: "동시 매도" },
];

export const WINDOW_CHOICES: readonly SegmentedOption<AccumulationWindowOption>[] = [
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
];

export const STYLE_CHOICES: readonly SegmentedOption<EtfAccumulationStyle>[] = [
  { value: "active", label: "액티브만" },
  { value: "all", label: "전체" },
];

export interface DirectionCopy {
  chips: readonly { value: AccumulationCondition; label: string }[];
  kpiLabel: string;
  kpiTotal: string;
  kpiEdge: string;
  kpiTop: string;
  kpiTopUnit: string;
  kpiTrend: string;
  kpiTrendSub: string;
  radarLegend: readonly { tone: string; label: string }[];
  radarZoneLabel: string;
  radarNullTick: string;
  tableLabel: string;
  tableSectionLabel: string;
  tableHeading: string;
  countHeader: string;
  countAriaVerb: string;
  edgeLabel: string;
  expandVerb: string;
  contribRegionVerb: string;
  helpLabel: string;
  helpText: string;
  loadingLabel: string;
  failureWhat: string;
  emptyTitle: string;
}

export const DIRECTION_COPY: Record<EtfAccumulationDirection, DirectionCopy> = {
  buy: {
    chips: [
      { value: "added", label: "신규 편입 포함" },
      { value: "aligned", label: "이평선 정배열 3▲" },
      { value: "multi", label: "3개+ 동시 매집" },
      { value: "surge", label: "비중 급증 +15%↑" },
    ],
    kpiLabel: "동시 매집 요약",
    kpiTotal: "동시 매집 종목",
    kpiEdge: "신규 편입 발생",
    kpiTop: "최다 컨센서스",
    kpiTopUnit: "개 ETF 동시 매수",
    kpiTrend: "이평선 정배열 일치",
    kpiTrendSub: "3▲ 정배열",
    radarLegend: [
      { tone: "added", label: "신규 편입 포함" },
      { tone: "aligned", label: "이평 정배열 3▲" },
      { tone: "normal", label: "일반 매집" },
    ],
    radarZoneLabel: "고확신 구간 (3개+ · +15%↑)",
    radarNullTick: "신규편입",
    tableLabel: "동시 매집 종목 표",
    tableSectionLabel: "동시 매집 종목",
    tableHeading: "동시 매집 순위",
    countHeader: "매수 ETF",
    countAriaVerb: "매수",
    edgeLabel: "신규",
    expandVerb: "매집",
    contribRegionVerb: "매집",
    helpLabel: "동시 매집 설명",
    helpText:
      "공통 배율로 CU 크기 변화를 제거한 뒤 기간 내 신규 편입하거나 수량을 1% 넘게 늘린 ETF 수를 종목별로 집계합니다. 공시된 바스켓의 차이이며 실제 체결 내역이 아닙니다.",
    loadingLabel: "동시 매집 종목을 불러오는 중입니다",
    failureWhat: "동시 매집",
    emptyTitle: "이 기간에 동시 매집 종목이 없습니다",
  },
  sell: {
    chips: [
      { value: "added", label: "편출 포함" },
      { value: "aligned", label: "이평선 역배열 0▲" },
      { value: "multi", label: "3개+ 동시 매도" },
      { value: "surge", label: "비중 급감 -15%↓" },
    ],
    kpiLabel: "동시 매도 요약",
    kpiTotal: "동시 매도 종목",
    kpiEdge: "전량 편출 발생",
    kpiTop: "최다 이탈 종목",
    kpiTopUnit: "개 ETF 동시 매도",
    kpiTrend: "이평선 역배열 일치",
    kpiTrendSub: "0▲ 역배열",
    radarLegend: [
      { tone: "removed", label: "전량 편출 포함" },
      { tone: "inverse", label: "이평 역배열 0▲" },
      { tone: "normal", label: "일반 매도" },
    ],
    radarZoneLabel: "집중 이탈 구간 (3개+ · -15%↓)",
    radarNullTick: "전량편출",
    tableLabel: "동시 매도 종목 표",
    tableSectionLabel: "동시 매도 종목",
    tableHeading: "동시 매도 순위",
    countHeader: "매도 ETF",
    countAriaVerb: "매도",
    edgeLabel: "편출",
    expandVerb: "매도",
    contribRegionVerb: "매도",
    helpLabel: "동시 매도 설명",
    helpText:
      "공통 배율로 CU 크기 변화를 제거한 뒤 기간 내 전량 편출하거나 수량을 1% 넘게 줄인 ETF 수를 종목별로 집계합니다. 공시된 바스켓의 차이이며 실제 체결 내역이 아닙니다.",
    loadingLabel: "동시 매도 종목을 불러오는 중입니다",
    failureWhat: "동시 매도",
    emptyTitle: "이 기간에 동시 매도 종목이 없습니다",
  },
};

export interface PhoneAccumulationViewProps {
  readonly state: AccumulationUrlState;
  readonly direction: EtfAccumulationDirection;
  readonly windowOption: AccumulationWindowOption;
  readonly style: EtfAccumulationStyle;
  readonly conditions: ReadonlySet<AccumulationCondition>;
  readonly hasNonDefault: boolean;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly onRetry: () => void;
  readonly fromDate: string | null;
  readonly toDate: string | null;
  readonly collectedDays: number;
  readonly totalRows: number;
  readonly visibleTableRows: readonly EtfAccumulationRow[];
  readonly tableQuery: string;
  readonly onTableQueryChange: (next: string) => void;
  readonly onToggleCondition: (key: AccumulationCondition, pressed: boolean) => void;
  readonly onResetInteraction: () => void;
  readonly onChange: (next: AccumulationUrlState) => void;
  readonly onOpenReverse: (stockCode: string) => void;
}

export function PhoneAccumulationView({
  state,
  direction,
  windowOption,
  style,
  conditions,
  hasNonDefault,
  isPending,
  isError,
  onRetry,
  fromDate,
  toDate,
  collectedDays,
  totalRows,
  visibleTableRows,
  tableQuery,
  onTableQueryChange,
  onToggleCondition,
  onResetInteraction,
  onChange,
  onOpenReverse,
}: PhoneAccumulationViewProps) {
  const copy = DIRECTION_COPY[direction];
  const phoneHeading = direction === "buy" ? "여러 ETF가 함께 늘린 종목" : "여러 ETF가 함께 줄인 종목";
  const phoneVerb = direction === "buy" ? "늘림" : "줄임";

  return (
    <>
      <div className="phone-etf-chip-scroll" role="group" aria-label="함께 산 종목 조건">
        {DIRECTION_CHOICES.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className="phone-etf-chip-btn"
            aria-pressed={direction === opt.value}
            onClick={() => {
              if (opt.value === direction) return;
              onResetInteraction();
              onChange({ ...state, direction: opt.value, filters: [], selected: null, zoom: "all" });
            }}
          >
            {opt.label}
          </button>
        ))}
        {WINDOW_CHOICES.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className="phone-etf-chip-btn"
            aria-pressed={windowOption === opt.value}
            onClick={() => {
              if (opt.value === windowOption) return;
              onResetInteraction();
              onChange({ ...state, window: opt.value, selected: null });
            }}
          >
            {opt.label}
          </button>
        ))}
        {STYLE_CHOICES.map((opt) => (
          <button
            key={opt.value}
            type="button"
            className="phone-etf-chip-btn"
            aria-pressed={style === opt.value}
            onClick={() => {
              if (opt.value === style) return;
              onResetInteraction();
              onChange({ ...state, scope: opt.value, selected: null });
            }}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {totalRows > 0 && (
        <div className="phone-etf-chip-scroll" role="group" aria-label="동시 매집 필터">
          {copy.chips.map((option) => (
            <button
              key={option.value}
              type="button"
              className="phone-etf-chip-btn"
              aria-pressed={conditions.has(option.value)}
              onClick={() => onToggleCondition(option.value, !conditions.has(option.value))}
            >
              {option.label}
            </button>
          ))}
          {hasNonDefault && (
            <button
              type="button"
              className="phone-etf-chip-btn"
              onClick={() => {
                onResetInteraction();
                onChange(DEFAULT_ACCUMULATION_STATE);
              }}
            >
              초기화
            </button>
          )}
        </div>
      )}

      {isPending ? (
        <Loading label={copy.loadingLabel} />
      ) : isError ? (
        <Failure what={copy.failureWhat} retry={onRetry} />
      ) : fromDate === null || toDate === null ? (
        <Notice title="수집일이 2일 이상 쌓이면 집계됩니다">
          {collectedDays === 0 ? "아직 수집한 날짜가 없습니다" : `현재 수집일 ${collectedDays}일`}
        </Notice>
      ) : totalRows === 0 ? (
        <Notice title={copy.emptyTitle}>기간이나 대상 ETF 조건을 바꿔 보세요</Notice>
      ) : (
        <section className="phone-etf-card" aria-label={phoneHeading}>
          <div className="phone-etf-sec-row">
            <h3 className="phone-etf-sec-title">{phoneHeading}</h3>
            <span className="phone-etf-sec-meta">{windowOption}일</span>
          </div>
          <input
            type="search"
            className="phone-etf-search-input"
            aria-label="종목 검색"
            placeholder="종목명·코드 검색"
            value={tableQuery}
            onChange={(event) => onTableQueryChange(event.target.value)}
          />
          {visibleTableRows.length === 0 ? (
            <Notice title="선택한 조건에 맞는 종목이 없습니다" wide={false} />
          ) : (
            <ul className="phone-etf-list" aria-label={phoneHeading}>
              {visibleTableRows.map((row) => {
                const count = rowEtfCount(row, direction);
                const edge = rowEdgeCount(row, direction);
                const changeDirection =
                  row.medianRealChange === null
                    ? "flat"
                    : row.medianRealChange > 0
                      ? "up"
                      : row.medianRealChange < 0
                        ? "down"
                        : "flat";
                return (
                  <li key={row.code}>
                    <button
                      type="button"
                      className="phone-etf-row-btn"
                      data-code={row.code}
                      aria-label={`${row.name} 담은 ETF 보기`}
                      onClick={() => onOpenReverse(row.code)}
                    >
                      <span className="phone-etf-row-main">
                        <span className="phone-etf-row-title">{row.name}</span>
                        <span className="phone-etf-row-sub">
                          <span>ETF {count}곳이 {phoneVerb}</span>
                          {edge > 0 && (
                            <span>
                              · {copy.edgeLabel} {edge}
                            </span>
                          )}
                          <span className="etf-ma-cell">
                            <MaMarks ma={row.ma} />
                          </span>
                        </span>
                      </span>
                      <span className="phone-etf-row-side">
                        <span className="phone-etf-row-val" data-direction={changeDirection}>
                          {row.medianRealChange === null
                            ? copy.radarNullTick
                            : formatMedianRealChange(row.medianRealChange)}
                        </span>
                        <span className="phone-etf-row-note">{row.code}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
    </>
  );
}
