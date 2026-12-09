import { type CSSProperties, memo, useCallback, useMemo } from "react";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorPeriod } from "../../api/generated/InvestorPeriod";
import type { InvestorPreset } from "../../api/generated/InvestorPreset";
import type { InvestorView } from "../../api/generated/InvestorView";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfo } from "../../api/queries";
import type { WindowId } from "../../layout/kinds";
import { isIndexCode } from "../../lib/symbol";
import { isPublicMode } from "../../public-mode/serverMode";
import { useKiwoomLinkStore } from "../../stores/kiwoomLink";
import { tapeRowHeightPx } from "../../persist/density";
import { DEFAULT_INVESTOR_VIEW, useLayoutStore } from "../../stores/layout";
import { HistoryEdgeEmpty } from "../history-edge/HistoryEdgeEmpty";
import { formatHistoryStart, NO_SYMBOL_DATA_EDGE } from "../history-edge/historyEdge";
import { InlineSymbolInput } from "../market-window/InlineSymbolInput";
import { MarketSymbolName } from "../market-window/MarketHead";
import { FeedConnectGate, UnlinkedEmptyState, useLinkedSymbol } from "../market-window/MarketWindowGate";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useWindowVisible } from "../workspace/windowVisibility";
import {
  columnsForPreset,
  formatChangeRateBp,
  formatCloseWon,
  formatDayShort,
  formatInvestorValue,
  gridTemplateFor,
  investorFieldValue,
  presetMinWidth,
  resolvePreset,
  UNIT_SUFFIX,
  valueTone,
} from "./columns";
import { computeAllLeadingStreaks, summarizePeriod } from "./summary";
import { type HistoryEndReason, useInvestorDays } from "./useInvestorDays";
import "./investors.css";
import { linkUserText } from "../status/linkText";
import { ColHead } from "../ui/ColHead";

const SCROLL_LOAD_THRESHOLD_PX = 24;

const UNITS: readonly { readonly value: InvestorViewUnit; readonly label: string }[] = [
  { value: "eok", label: "억" },
  { value: "million", label: "백만" },
  { value: "shares", label: "주" },
];

const PRESETS: readonly { readonly value: InvestorPreset; readonly label: string }[] = [
  { value: "auto", label: "자동" },
  { value: "summary", label: "요약" },
  { value: "major", label: "주요" },
  { value: "all", label: "전체" },
];

const PERIODS: readonly { readonly value: InvestorPeriod; readonly label: string }[] = [
  { value: "d5", label: "5일" },
  { value: "d20", label: "20일" },
  { value: "d60", label: "60일" },
];

function useInvestorView(id: WindowId): readonly [InvestorView, (patch: Partial<InvestorView>) => void] {
  const stored = useLayoutStore((s) => {
    const win = s.layout.windows.find((w) => w.id === id);
    return win?.kind === "investors" ? win.view : undefined;
  });
  const view = stored ?? DEFAULT_INVESTOR_VIEW;
  const update = useCallback(
    (patch: Partial<InvestorView>) => {
      useLayoutStore.getState().setInvestorsView(id, { ...view, ...patch });
    },
    [id, view],
  );
  return [view, update];
}

const TONE_CLASS = {
  up: "inv-tone-up",
  down: "inv-tone-down",
  flat: "inv-tone-flat",
} as const;

const SummaryBar = memo(function SummaryBar({
  rows,
  period,
  unit,
}: {
  readonly rows: readonly InvestorDay[];
  readonly period: InvestorPeriod;
  readonly unit: InvestorViewUnit;
}) {
  const summary = useMemo(() => summarizePeriod(rows, period), [rows, period]);
  const suffix = UNIT_SUFFIX[unit];
  return (
    <div
      className="inv-summary"
      data-testid="investors-summary"
      data-period={period}
      data-actual-days={summary.actualDays}
    >
      {summary.actors.map((actor) => {
        const tone = valueTone(actor.total);
        const formatted = formatInvestorValue(actor.total, unit);
        const widthPct = `${Math.round(actor.ratio * 50)}%`;
        const streakLabel =
          actor.streak === null
            ? null
            : `${actor.streak.days}일 연속 ${actor.streak.direction === "buy" ? "순매수" : "순매도"}`;
        return (
          <div
            key={actor.key}
            className="inv-summary-item"
            data-summary-actor={actor.key}
            data-summary-total={actor.total}
            title={`${actor.label} ${summary.actualDays}일 누적 ${formatted}${suffix}${streakLabel ? ` · ${streakLabel}` : ""}`}
          >
            <div className="inv-summary-top">
              <span className="inv-summary-meta">
                <span className="inv-summary-label">
                  {actor.label} {summary.requestedDays}일
                </span>
                {actor.streak !== null && (
                  <span
                    className={`inv-summary-streak ${actor.streak.direction === "buy" ? "inv-tone-up" : "inv-tone-down"}`}
                    data-testid={`investors-streak-${actor.key}`}
                    data-streak-days={actor.streak.days}
                    data-streak-dir={actor.streak.direction}
                  >
                    {streakLabel}
                  </span>
                )}
              </span>
              <span className={`inv-summary-val ${TONE_CLASS[tone]}`}>
                {formatted}
                {suffix}
              </span>
            </div>
            <div className="inv-bar-track" aria-hidden="true">
              <span className="inv-bar-zero" />
              {tone !== "flat" && (
                <span className="inv-bar-fill" data-tone={tone} style={{ width: widthPct }} />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
});

const InvestorsTable = memo(function InvestorsTable({
  rows,
  estimatedDays,
  preset,
  unit,
  today,
  hasNextPage,
  isFetchingNextPage,
  endReason,
  onLoadMore,
}: {
  readonly rows: readonly InvestorDay[];
  readonly estimatedDays: ReadonlySet<KstDate>;
  readonly preset: InvestorPreset;
  readonly unit: InvestorViewUnit;
  readonly today: KstDate;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly endReason: HistoryEndReason;
  readonly onLoadMore: () => void;
}) {
  const windowed = useWindowedRows(rows.length, (density) => tapeRowHeightPx(density) + 3);
  const resolved = resolvePreset(preset, windowed.width, unit);
  const columns = useMemo(() => columnsForPreset(resolved), [resolved]);
  const minWidth = useMemo(() => presetMinWidth(resolved, unit), [resolved, unit]);
  const gridTemplate = useMemo(() => gridTemplateFor(columns, unit), [columns, unit]);
  const streaks = useMemo(() => computeAllLeadingStreaks(rows), [rows]);

  const handleScroll = useCallback(() => {
    windowed.onScroll();
    const el = windowed.scroller.current;
    if (!el || !hasNextPage || isFetchingNextPage) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight <= SCROLL_LOAD_THRESHOLD_PX) {
      onLoadMore();
    }
  }, [windowed, hasNextPage, isFetchingNextPage, onLoadMore]);

  const tableStyle = {
    "--inv-cols": gridTemplate,
    "--inv-min-w": `${minWidth}px`,
    "--inv-row-h": `${windowed.rowHeight}px`,
  } as CSSProperties;

  const visibleRows = rows.slice(windowed.range.start, windowed.range.end);

  const footerText = isFetchingNextPage
    ? "이전 기간 불러오는 중..."
    : endReason.kind === "kiwoom_starts_later"
      ? formatHistoryStart(endReason.firstDay, today)
      : endReason.kind === "public_limit"
        ? "공용 모드는 최근 1년까지"
        : null;

  return (
    <div
      className="inv-table"
      role="table"
      aria-label="일별 투자자"
      data-testid="investors-table"
      data-resolved-preset={resolved}
      data-col-count={columns.length}
      style={tableStyle}
    >
      <div ref={windowed.scroller} className="inv-body" data-testid="investors-scroller" onScroll={handleScroll}>
        <ColHead className="inv-tr inv-th" role="row">
          {columns.map((col) => (
            <span
              key={col.key}
              role="columnheader"
              data-col={col.key}
              data-group-edge={col.groupStart ? "" : undefined}
              className={`inv-cell ${col.kind === "date" ? "inv-cell-day" : "inv-cell-num"}`}
            >
              {col.label}
            </span>
          ))}
        </ColHead>
        <div ref={windowed.list} style={windowed.spacing}>
          {visibleRows.map((row, offset) => {
            const rowIndex = windowed.range.start + offset;
            const isEstimated = estimatedDays.has(row.day);
            return (
              <div
                key={row.day}
                className={`inv-tr${isEstimated ? " inv-row-estimated" : ""}`}
                role="row"
                data-testid="investors-row"
                data-day={row.day}
                data-estimated={isEstimated ? "true" : undefined}
              >
                {columns.map((col) => {
                  if (col.kind === "date") {
                    return (
                      <span
                        key={col.key}
                        role="cell"
                        data-col={col.key}
                        className="inv-cell inv-cell-day"
                        title={isEstimated ? `${row.day} (장중 잠정)` : row.day}
                      >
                        {isEstimated && (
                          <span
                            className="inv-est-dot"
                            data-testid="investors-estimated-dot"
                            aria-label="잠정"
                          />
                        )}
                        <span>{formatDayShort(row.day)}</span>
                      </span>
                    );
                  }
                  if (col.kind === "price") {
                    return (
                      <span
                        key={col.key}
                        role="cell"
                        data-col={col.key}
                        className="inv-cell inv-cell-num"
                      >
                        {formatCloseWon(row.closeWon)}
                      </span>
                    );
                  }
                  if (col.kind === "rate") {
                    const tone = valueTone(row.changeRateBp);
                    return (
                      <span
                        key={col.key}
                        role="cell"
                        data-col={col.key}
                        className={`inv-cell inv-cell-num ${TONE_CLASS[tone]}`}
                      >
                        {formatChangeRateBp(row.changeRateBp, row.closeWon)}
                      </span>
                    );
                  }
                  const fieldKey = col.investorKey!;
                  const val = investorFieldValue(row, fieldKey);
                  const tone = valueTone(val);
                  const streak = streaks[fieldKey];
                  const inStreak = streak !== undefined && rowIndex < streak.days;
                  const streakClass = inStreak
                    ? streak.direction === "buy"
                      ? " inv-streak-buy"
                      : " inv-streak-sell"
                    : "";
                  return (
                    <span
                      key={col.key}
                      role="cell"
                      data-col={col.key}
                      data-streak={inStreak ? streak.direction : undefined}
                      className={`inv-cell inv-cell-num ${TONE_CLASS[tone]}${col.groupStart ? " inv-cell-group" : ""}${streakClass}`}
                    >
                      {formatInvestorValue(val, unit)}
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
        {footerText !== null && (
          <div className="inv-footer" data-testid="investors-footer">
            {footerText}
          </div>
        )}
      </div>
    </div>
  );
});

function InvestorsStockBody({
  id,
  code,
  view,
  onUpdateView,
}: {
  readonly id: WindowId;
  readonly code: SymbolCode;
  readonly view: InvestorView;
  readonly onUpdateView: (patch: Partial<InvestorView>) => void;
}) {
  const windowVisible = useWindowVisible();
  const link = useKiwoomLinkStore((s) => s.status);
  const publicMode = isPublicMode();
  const kiwoomBlocked =
    !publicMode &&
    link !== null &&
    (link.state === "noKey" || link.state === "disconnected" || link.state === "failed");

  const data = useInvestorDays(code, view.unit, !kiwoomBlocked, windowVisible);
  const effectiveUnit = data.effectiveViewUnit;

  const controls = (
    <div className="inv-controls">
      <div className="inv-seg" role="group" aria-label="단위">
        {UNITS.map((option) => {
          const disabled = data.amountUnsupported && option.value !== "shares";
          return (
            <button
              key={option.value}
              type="button"
              className="inv-seg-btn"
              aria-pressed={effectiveUnit === option.value}
              data-investor-unit={option.value}
              disabled={disabled}
              title={disabled ? "현재 시세 공급원은 수량(주) 단위만 지원합니다" : undefined}
              onClick={() => onUpdateView({ unit: option.value })}
            >
              {option.label}
            </button>
          );
        })}
      </div>
      <div className="inv-seg" role="group" aria-label="열 구성">
        {PRESETS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="inv-seg-btn"
            aria-pressed={view.preset === option.value}
            data-investor-preset={option.value}
            onClick={() => onUpdateView({ preset: option.value })}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="inv-seg" role="group" aria-label="누적 기간">
        {PERIODS.map((option) => (
          <button
            key={option.value}
            type="button"
            className="inv-seg-btn"
            aria-pressed={view.period === option.value}
            data-investor-period={option.value}
            onClick={() => onUpdateView({ period: option.value })}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );

  let body: React.ReactNode;
  if (kiwoomBlocked) {
    body = <FeedConnectGate testId="investors-connect-gate" message={linkUserText(link)} />;
  } else if (data.isPending) {
    body = <Skeleton label="일별 투자자 불러오는 중" shape="row" />;
  } else if (data.isError) {
    const apiErr = data.error instanceof ApiRequestError ? data.error : null;
    if (!publicMode && apiErr?.code === "kiwoom_unavailable") {
      body = <FeedConnectGate testId="investors-connect-gate" message={apiErr.message} />;
    } else {
      body = (
        <div
          className="mw-gate"
          data-testid="investors-error"
          data-error-reason={apiErr?.reason ?? undefined}
          data-retry-at={apiErr?.retryAt ?? undefined}
        >
          <ErrorState
            message={apiErr?.message ?? "일별 투자자 자료를 불러오지 못했습니다"}
            retry={data.refetch}
          />
        </div>
      );
    }
  } else if (data.rows.length === 0) {
    body = (
      <div className="mw-gate" data-testid="investors-empty">
        <HistoryEdgeEmpty edge={NO_SYMBOL_DATA_EDGE} />
      </div>
    );
  } else {
    body = (
      <>
        {data.amountUnsupported && (
          <div className="inv-notice" data-testid="investors-amount-fallback">
            현재 시세 공급원은 금액 단위를 지원하지 않아 수량(주)으로 표시합니다
          </div>
        )}
        <SummaryBar rows={data.rows} period={view.period} unit={effectiveUnit} />
        <InvestorsTable
          rows={data.rows}
          estimatedDays={data.estimatedDays}
          preset={view.preset}
          unit={effectiveUnit}
          today={data.today}
          hasNextPage={data.hasNextPage}
          isFetchingNextPage={data.isFetchingNextPage}
          endReason={data.endReason}
          onLoadMore={data.fetchNextPage}
        />
      </>
    );
  }

  return (
    <div
      className="mw-frame inv"
      data-testid="investors-window"
      data-symbol={code}
      data-unit={effectiveUnit}
      data-preset={view.preset}
      data-period={view.period}
    >
      <div className="mw-head inv-head">
        <MarketSymbolName windowId={id} code={code} />
        {controls}
      </div>
      {body}
    </div>
  );
}

export function InvestorsWindow({ id }: { id: WindowId }) {
  const code = useLinkedSymbol(id);
  const symbolName = useSymbolInfo(code).data?.name ?? null;
  const [view, updateView] = useInvestorView(id);

  if (code === null || isIndexCode(code)) {
    return (
      <div
        className="mw-frame inv"
        data-testid="investors-window"
        data-symbol={code ?? ""}
        data-unit={view.unit}
        data-preset={view.preset}
        data-period={view.period}
      >
        <div className="mw-head inv-head">
          <InlineSymbolInput
            windowId={id}
            code={code}
            name={symbolName}
            placeholder="종목 미선택"
            className="mw-head-name"
            testId="market-symbol-name"
          />
        </div>
        {code === null ? (
          <UnlinkedEmptyState id={id} />
        ) : (
          <div className="mw-gate" data-testid="investors-index-empty">
            <EmptyState title="지수에는 투자자별 자료가 없습니다" />
          </div>
        )}
      </div>
    );
  }

  return (
    <InvestorsStockBody
      key={code}
      id={id}
      code={code}
      view={view}
      onUpdateView={updateView}
    />
  );
}
