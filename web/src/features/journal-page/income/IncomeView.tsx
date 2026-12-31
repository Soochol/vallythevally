import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import type { RealizedDaySale } from "../../../api/realizedSales";
import type { DayRange } from "../../../journal/realizedSales";
import { useAccountBalance } from "../../order/useAccountBalance";
import { JOURNAL_PATH } from "../../page-rail/pages";
import { PageFloat } from "../../pages/PageDrop";
import { Segmented } from "../../ui/Segmented";
import { HistoryGapState, type HistoryGap } from "../HistoryGapState";
import { HistoryStatus, type HistoryStatusProps } from "../HistoryStatus";
import { formatPct, formatWon, toneClass } from "../journalEngine";
import { useJournalStore } from "../journalStore";
import type { JournalTrade } from "../journalTypes";
import { DEMO_HOLDINGS } from "./demoHoldings";
import { IncomeChart } from "./IncomeChart";
import { cutText, heldUnits, incomeDays, incomePeriodText, incomeUnits, mergedHeld, openedUnit, reachesToday, steppedIncome, sumIncome, unitLabel, type Coverage, type IncomeGrain, type IncomePeriod, type IncomeUnit } from "./incomeModel";
import { IncomeTable } from "./IncomeTable";
import { PeriodStep } from "./PeriodStep";

interface Props extends HistoryStatusProps {
  readonly accountRef: string | null;
  readonly connected: boolean;
  readonly trades: readonly JournalTrade[];
  readonly sales: readonly RealizedDaySale[];
  readonly period: IncomePeriod;
  readonly range: DayRange;
  readonly first: string;
  readonly today: string;
  readonly coverage: Coverage;
  readonly cutFrom: string | null;
  readonly counted: boolean;
  readonly gap: HistoryGap | null;
  readonly gapText: string;
}

const GRAINS: readonly { readonly value: IncomeGrain; readonly label: string }[] = [
  { value: "day", label: "일간" },
  { value: "week", label: "주간" },
  { value: "month", label: "월간" },
  { value: "year", label: "연간" },
];
const NO_UNITS: readonly IncomeUnit[] = [];

export function IncomeView({ accountRef, connected, trades, sales, period, range, first, today, coverage, cutFrom, counted, gap, gapText, ...status }: Props) {
  const navigate = useNavigate();
  const heldWanted = useJournalStore((s) => s.incomeHeld);
  const demoMode = useJournalStore((s) => s.demoMode);
  const setIncome = useJournalStore((s) => s.setIncome);
  const setIncomeHeld = useJournalStore((s) => s.setIncomeHeld);
  const setPeriod = useJournalStore((s) => s.setPeriod);
  const clearFilter = useJournalStore((s) => s.clearFilter);
  const [hovered, setHovered] = useState<number | null>(null);

  const holdable = reachesToday(range, today);
  const withHeld = heldWanted && holdable;
  const balance = useAccountBalance(accountRef, withHeld && connected);
  const days = useMemo(() => incomeDays(trades, sales), [trades, sales]);
  const sold = useMemo(() => incomeUnits(days, period.grain, range), [days, period.grain, range]);
  const held = useMemo(() => (withHeld ? heldUnits(demoMode ? DEMO_HOLDINGS : balance.data, today) : NO_UNITS), [withHeld, demoMode, balance.data, today]);
  const units = useMemo(() => [...sold, ...held], [sold, held]);
  const drawn = useMemo(() => [...sold, ...mergedHeld(held)], [sold, held]);
  const labelsOf = (shown: readonly IncomeUnit[]) => shown.map((unit) => unitLabel(unit, period, today));
  const pointed = hovered !== null && hovered < drawn.length ? hovered : null;

  const total = sumIncome(units);
  const buyTotal = sumIncome(sold);
  const heldTotal = sumIncome(held);
  const costEstimated = units.some((unit) => unit.costEstimated);
  const count = sold.reduce((sum, unit) => sum + unit.count, 0);
  const tone = toneClass(total.pnl);
  const heldText = held.length > 0 ? ` · 보유 ${held.length}종목` : "";
  const unknown = units.length === 0 && coverage !== "whole";
  const won = (value: number, signed: boolean) => (unknown ? "—" : `${formatWon(value, signed)}원`);
  const facts: readonly (readonly [string, string])[] = [
    ["매수 금액", won(total.buy, false)],
    ["매도 금액", won(buyTotal.sell, false)],
    ...(held.length > 0 ? [["보유 평가 금액", `${formatWon(heldTotal.sell, false)}원`] as const] : []),
    ["수수료와 세금", `${costEstimated ? "약 " : ""}${won(total.cost, false)}`],
    ["거래", `${counted && !unknown ? `${count}건` : "—"}${heldText}`],
  ];

  const change = (next: typeof period) => {
    setHovered(null);
    setIncome(next);
  };
  const step = (dir: -1 | 1) => {
    const next = steppedIncome(period, dir, first, today);
    if (next !== null) change(next);
  };
  const canOpen = (unit: IncomeUnit) => unit.heldName === null;
  const open = (unit: IncomeUnit) => {
    const inside = openedUnit(unit, period);
    if (inside !== null) return change(inside);
    clearFilter("*");
    setPeriod({ type: period.grain === "week" ? "week" : "day", anchor: unit.start });
    void navigate(JOURNAL_PATH);
  };
  const shared = { hovered: pointed, onHover: setHovered, canOpen, onOpen: open };

  return (
    <div className="jrn-shell" data-testid="income-view">
      <PageFloat>
        <div className="jrn-top-inner" data-private="">
          <Segmented label="묶는 단위" mode="pressed" size="sm" value={period.grain} options={GRAINS} onChange={(grain) => change({ ...period, grain })} />
          <PeriodStep
            text={incomePeriodText(period, today)}
            picked={period.picked}
            shown={range}
            first={first}
            today={today}
            hasPrevious={steppedIncome(period, -1, first, today) !== null}
            hasNext={steppedIncome(period, 1, first, today) !== null}
            testId="income-period"
            onStep={step}
            onPick={(picked) => change({ ...period, picked })}
          />
          <Segmented
            label="셀 범위"
            mode="pressed"
            size="sm"
            value={withHeld ? "held" : "sold"}
            options={[
              { value: "sold", label: "매매 완료" },
              { value: "held", label: "보유 포함", disabled: !holdable, title: holdable ? undefined : "오늘이 든 기간에서 볼 수 있습니다" },
            ]}
            onChange={(value) => {
              setHovered(null);
              setIncomeHeld(value === "held");
            }}
          />
          <span className="jrn-grow" />
          <HistoryStatus {...status} />
        </div>
      </PageFloat>
      {gap !== null ? (
        <div className="jrn-state-wrap">
          <HistoryGapState gap={gap} errorText={gapText} onRetry={status.onRetryHistory} />
        </div>
      ) : (
        <div className="jrn-income">
          <div className="jrn-income-top">
            <section className="jrn-income-sum" aria-label="수익 금액">
              <h2>수익 금액</h2>
              <div className="jrn-income-total" data-testid="income-total">
                <b className={tone === "" ? undefined : `jrn-${tone}`}>{won(total.pnl, true)}</b>
                {total.buy > 0 && <small className={tone === "" ? undefined : `jrn-${tone}`}>{formatPct((total.pnl / total.buy) * 100)}</small>}
              </div>
              <dl>
                {facts.map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              {cutFrom !== null && units.length > 0 && <p>{cutText(cutFrom, today)}</p>}
              {withHeld && !demoMode && balance.isError && balance.data === null && (
                <p role="status">
                  잔고를 받지 못했습니다
                  <button type="button" className="jrn-txt-btn" onClick={balance.refetch}>다시 시도</button>
                </p>
              )}
            </section>
            <IncomeChart {...shared} units={drawn} labels={labelsOf(drawn)} drawKey={`${period.grain}|${range.join()}|${withHeld}`} />
          </div>
          <div className="jrn-income-rows">
            <IncomeTable {...shared} units={units} labels={labelsOf(units)} soldCount={sold.length} grain={period.grain} counted={counted} />
            {units.length === 0 && <p className="jrn-income-none">{unknown ? "이 기간의 매매 자료가 없습니다" : "이 기간에 판 종목이 없습니다"}</p>}
          </div>
        </div>
      )}
    </div>
  );
}
