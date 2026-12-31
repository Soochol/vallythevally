import { useEffect, useMemo, useRef, useState } from "react";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import { allWatchlistSymbols } from "../../../lib/watchlist";
import { useWatchlists } from "../../../stores/watchlist";
import { ChevronLeftIcon, ChevronRightIcon } from "../../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Chip } from "../../ui/Chip";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import { BlockWall, type WallMeasure } from "./BlockWall";
import type { MoveWindow } from "./desktopUrl";
import { dayRangeText, dayText } from "./etfText";
import type { Figures } from "./fundSearch";
import type { MarketCaps } from "./moveAmounts";
import { PageBlock } from "./PageBlock";
import { StockPanel } from "./StockPanel";
import { busiestFunds, changedHoldings, type FundActivity, fundActivityOf, netFunds, type StockMoves } from "./stockMoves";
import { TableDialog, type TableRow } from "./TableDialog";
import { spanText, usePrepareStockMoves, useStockMoves } from "./useStockMoves";
import { type MovePeriod, mostMoved, wallHeadline, wallLead, wonHeadline } from "./wallStory";

const BUSY_FUNDS = 7;
const MIN_FUNDS_IN_TABLE = 2;
const WALL_SKELETON_HEIGHT = 480;
const PLAY_STEP_MS = 1_700;
const NO_CAPS: MarketCaps = new Map();

const MEASURE_OPTIONS: readonly SegmentedOption<WallMeasure>[] = [
  { value: "funds", label: "ETF 수" },
  { value: "won", label: "금액" },
];

const WINDOW_OPTIONS: readonly SegmentedOption<MoveWindow>[] = [
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
];

function tableRows(stocks: readonly StockMoves[]): TableRow[] {
  return stocks
    .filter((stock) => stock.bought.length + stock.sold.length >= MIN_FUNDS_IN_TABLE)
    .toSorted((a, b) => netFunds(b) - netFunds(a) || b.bought.length - a.bought.length)
    .map((stock) => ({
      key: stock.code,
      name: stock.name,
      cells: [
        { text: stock.bought.length, tone: stock.bought.length > 0 ? "up" : "flat" },
        { text: stock.bought.filter((move) => move.kind === "added").length },
        { text: stock.sold.length, tone: stock.sold.length > 0 ? "down" : "flat" },
        { text: stock.sold.filter((move) => move.kind === "removed").length },
      ],
    }));
}

function useDayReplay(comparedDays: readonly string[], prepare: (day: string | null) => Promise<void>, onDay: (day: string | null) => void) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const show = async ([next, ...later]: readonly (string | null)[]) => {
      if (next === undefined) {
        setPlaying(false);
        return;
      }
      await prepare(next);
      if (!live) return;
      onDay(next);
      timer = setTimeout(() => void show(later), PLAY_STEP_MS);
    };
    void show([...comparedDays, null]);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [playing, comparedDays, prepare, onDay]);
  return { playing, setPlaying };
}

function DayStepper({ days, on, period, prepare, onDay }: { days: readonly string[]; on: string | null; period: MovePeriod; prepare: (day: string | null) => Promise<void>; onDay: (day: string | null) => void }) {
  const { playing, setPlaying } = useDayReplay(days, prepare, onDay);
  const steps: readonly (string | null)[] = [...days, null];
  const at = steps.indexOf(on);
  const latestAsk = useRef(0);
  useEffect(() => () => {
    latestAsk.current += 1;
  }, []);
  const move = (by: number) => {
    const next = steps[at + by];
    if (next === undefined) return;
    latestAsk.current += 1;
    const ask = latestAsk.current;
    setPlaying(false);
    void prepare(next).then(() => {
      if (latestAsk.current === ask) onDay(next);
    });
  };
  return (
    <div className="eb-days" role="group" aria-label="비교할 날짜">
      <button type="button" className="icon-btn" aria-label="하루 앞" disabled={at <= 0} onClick={() => move(-1)}><ChevronLeftIcon /></button>
      <span className="eb-days-name" aria-live="polite">{on === null ? dayRangeText(period.from, period.to) : dayText(on)}</span>
      <button type="button" className="icon-btn" aria-label="하루 뒤" disabled={at === steps.length - 1} onClick={() => move(1)}><ChevronRightIcon /></button>
      <button type="button" className="btn" aria-pressed={playing} onClick={() => {
        latestAsk.current += 1;
        setPlaying(!playing);
      }}>{playing ? "멈춤" : "재생"}</button>
    </div>
  );
}

function FundNote({ activity, span, pinned, onOpenFund }: { activity: FundActivity | null; span: string; pinned: boolean; onOpenFund: ((code: string) => void) | null }) {
  if (activity === null) return <p className="eb-note">블록 하나가 ETF 하나입니다. 블록에 올리면 그 ETF가 다른 종목에서 무엇을 했는지 함께 켜집니다.</p>;
  return (
    <p className="eb-note">
      <span>
        <b>{activity.name}</b>: {span} <span data-tone="up">{activity.bought}종목을 담고</span> <span data-tone="down">{activity.sold}종목을 덜어냈습니다</span>
      </span>
      {pinned && onOpenFund !== null && <button type="button" className="btn" onClick={() => onOpenFund(activity.code)}>이 ETF 열기</button>}
    </p>
  );
}

export function WallSection({
  pageWidth,
  funds,
  marketCaps,
  window,
  selectedStock,
  startAtStock,
  pinnedFund,
  onPinFund,
  onWindow,
  onSelectStock,
  onOpenFund,
}: {
  pageWidth: number;
  funds: readonly EtfFundSummary[];
  marketCaps: Figures<number>;
  window: MoveWindow;
  selectedStock: string | null;
  startAtStock: boolean;
  pinnedFund: string | null;
  onPinFund: (code: string | null) => void;
  onWindow: (next: MoveWindow) => void;
  onSelectStock: (code: string) => void;
  onOpenFund: (code: string) => void;
}) {
  const windowDays = window === "20" ? 20 : 5;
  const [on, setOn] = useState<string | null>(null);
  const [measure, setMeasure] = useState<WallMeasure>("funds");
  const [onlyMine, setOnlyMine] = useState(false);
  const whole = useStockMoves(windowDays, "active");
  const moves = useStockMoves(windowDays, "active", on);
  const prepare = usePrepareStockMoves(windowDays, "active");
  const watchlists = useWatchlists();
  const mine = useMemo(() => new Set<string>(allWatchlistSymbols(watchlists)), [watchlists]);
  const caps = marketCaps.state === "ready" ? marketCaps.byFund : NO_CAPS;
  const comparedDays = whole.state === "ready" ? whole.comparedDays : [];
  const span = spanText(moves.state === "ready" ? moves : { on, days: windowDays });
  const [hoveredFund, setHoveredFund] = useState<string | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  const stocks = moves.state === "ready" ? moves.stocks : null;
  const activity = useMemo(() => fundActivityOf(stocks ?? []), [stocks]);
  const busy = useMemo(() => busiestFunds(activity, BUSY_FUNDS), [activity]);
  const litFund = hoveredFund ?? pinnedFund;
  const shownStock = selectedStock ?? (stocks === null ? null : ((mostMoved(stocks, "bought") ?? mostMoved(stocks, "sold"))?.code ?? null));
  const canOpen = pinnedFund !== null && funds.some((fund) => fund.code === pinnedFund);

  const notes = (
    <>
      <div className="eb-busy" role="group" aria-label="많이 바꾼 ETF">
        <span className="eb-busy-label">많이 바꾼 ETF</span>
        {busy.map((fund) => (
          <Chip key={fund.code} size="sm" pressed={pinnedFund === fund.code} onPressedChange={(next) => onPinFund(next ? fund.code : null)}>
            {fund.name} <span className="eb-count">{changedHoldings(fund)}</span>
          </Chip>
        ))}
      </div>
      <FundNote activity={litFund === null ? null : (activity.get(litFund) ?? null)} span={span} pinned={pinnedFund !== null && litFund === pinnedFund} onOpenFund={canOpen ? onOpenFund : null} />
    </>
  );

  const wall = (() => {
    if (moves.state === "pending") return <Skeleton label="ETF 구성 변화를 불러오는 중" shape="chart" minHeight={WALL_SKELETON_HEIGHT} />;
    if (moves.state === "failed") return <ErrorState message="ETF 구성 변화를 받지 못했습니다" retry={moves.retry} />;
    if (moves.state === "too-few-days") return <EmptyState kind="waiting" title="구성을 비교할 이틀치 자료를 기다리는 중입니다" />;
    if (moves.stocks.length === 0) return <EmptyState title="이 기간에 비중을 바꾼 액티브 ETF가 없습니다" />;
    if (measure === "won" && marketCaps.state !== "ready") {
      if (marketCaps.state === "failed") return <ErrorState message="ETF 시가총액을 받지 못했습니다" retry={marketCaps.retry} />;
      if (marketCaps.state === "pending") return <Skeleton label="ETF 시가총액을 불러오는 중" shape="chart" minHeight={WALL_SKELETON_HEIGHT} />;
    }
    if (measure === "won" && caps.size === 0) return <EmptyState kind="waiting" title="금액을 셈할 ETF 시가총액을 기다리는 중입니다" />;
    return <BlockWall stocks={moves.stocks} measure={measure} caps={caps} keptStocks={onlyMine ? mine : null} width={pageWidth} selectedStock={shownStock} litFund={litFund} notes={notes} onSelectStock={onSelectStock} onHoverFund={setHoveredFund} />;
  })();

  return (
    <PageBlock
      name="담은 종목과 덜어낸 종목"
      headline={stocks === null ? null : measure === "won" ? wonHeadline(stocks, caps) : wallHeadline(stocks)}
      lead={moves.state === "ready" && moves.stocks.length > 0 ? wallLead(moves.stocks, moves.period) : undefined}
      floats
      hidesFloatWhenPast
      actions={
        <>
          <Segmented label="벽의 단위" mode="pressed" options={MEASURE_OPTIONS} value={measure} onChange={(next) => setMeasure(next)} />
          <Segmented
            label="구성 비교 기간"
            mode="pressed"
            options={WINDOW_OPTIONS}
            value={window}
            onChange={(next) => {
              onPinFund(null);
              setOn(null);
              onWindow(next);
            }}
          />
          {whole.state === "ready" && whole.period !== null && comparedDays.length > 1 && <DayStepper key={window} days={comparedDays} on={on} period={whole.period} prepare={prepare} onDay={setOn} />}
          {mine.size > 0 && <Chip pressed={onlyMine} onPressedChange={setOnlyMine}>내 종목만</Chip>}
          <button type="button" className="btn" disabled={stocks === null || stocks.length === 0} onClick={() => setTableOpen(true)}>표로 보기</button>
        </>
      }
    >
      {wall}
      {shownStock !== null && (
        <StockPanel
          code={shownStock}
          wallMoves={moves}
          caps={caps}
          funds={funds}
          startHere={startAtStock && moves.state !== "pending"}
          onOpenFund={onOpenFund}
        />
      )}
      {tableOpen && stocks !== null && (
        <TableDialog
          title="종목마다 담은 ETF와 덜어낸 ETF"
          columns={["종목", "담은 ETF", "새로 담음", "덜어낸 ETF", "모두 덜어냄"]}
          rows={tableRows(stocks)}
          onClose={() => setTableOpen(false)}
        />
      )}
    </PageBlock>
  );
}
