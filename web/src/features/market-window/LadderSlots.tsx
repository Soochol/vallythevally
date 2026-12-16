import { memo, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { formatPrice } from "../../lib/format";
import { formatStrength } from "./format";
import type { InfoPager, LadderTrades } from "./useLadderMarket";
import { priceTone } from "./PriceLadder";
import { boxFillStyle } from "../replay-fills/rowFills";
import { isTradeHighlighted } from "../../layout/windows/tradeHighlight";
import type { TradeRow } from "../../feed/tradeTape";
import { INFO_TABS, type InfoKey, type InfoLine, type InfoPage, otherInfoPage } from "./quoteInfo";
import { scrollAction } from "./recentTrades";

const sameLine = (a: InfoLine, b: InfoLine): boolean =>
  a === b || (a.key === b.key && a.flipped === b.flipped && a.item.label === b.item.label && a.item.value === b.item.value && a.item.tone === b.item.tone);

const sameLines = (a: readonly InfoLine[], b: readonly InfoLine[]): boolean =>
  a === b || (a.length === b.length && a.every((line, index) => sameLine(line, b[index]!)));

const SHORT_INFO_LABEL: Readonly<Record<string, string>> = {
  시가: "시",
  "시가 등락": "시",
  고가: "고",
  "고가 등락": "고",
  저가: "저",
  "저가 등락": "저",
  기준가: "기",
  평균가: "평",
  거래량: "량",
  동시간비: "비",
  거래대금: "대금",
  회전율: "회전",
  예상체결가: "예상",
  "예상 등락": "예상",
  예상체결량: "예량",
  상한가: "상한",
  상한까지: "상한",
  하한가: "하한",
  하한까지: "하한",
  상승VI: "+VI",
  "상승VI 발동": "+VI",
  하락VI: "-VI",
  "하락VI 발동": "-VI",
  시가총액: "시총",
  상장주식: "주식",
};

const InfoRow = memo(function InfoRow({ line, onToggle }: { line: InfoLine; onToggle: (key: InfoKey) => void }) {
  const { item } = line;
  const shortLabel = SHORT_INFO_LABEL[item.label] ?? item.label;
  const tooltip = `${item.label} ${item.value}`;
  const content = <><span data-short={shortLabel}><i>{item.label}</i></span><b data-tone={item.tone ?? undefined}>{item.value}</b></>;
  if (line.key === undefined) {
    return (
      <div className="mw-card-row" data-testid="ladder-info" data-label={item.label} data-warn={item.tone === "warning" ? "" : undefined} title={tooltip}>
        {content}
      </div>
    );
  }
  const key = line.key;
  return (
    <button type="button" className="mw-card-row" data-testid="ladder-info" data-label={item.label} data-flipped={line.flipped ? "" : undefined} data-warn={item.tone === "warning" ? "" : undefined} title={tooltip} aria-pressed={Boolean(line.flipped)} onClick={() => onToggle(key)}>
      {content}
    </button>
  );
}, (a, b) => a.onToggle === b.onToggle && sameLine(a.line, b.line));

const InfoTabs = memo(function InfoTabs({
  idBase,
  page,
  select,
}: {
  idBase: string;
  page: InfoPage;
  select: InfoPager["select"];
}) {
  const refs = useRef<Partial<Record<InfoPage, HTMLButtonElement | null>>>({});
  const flipPage = () => select(otherInfoPage(page));
  const choose = (target: InfoPage) => {
    select(target);
    refs.current[target]?.focus();
  };
  return (
    <div className="mw-card-dots" role="tablist" aria-label="상세 정보" onClick={flipPage} onDoubleClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
      {INFO_TABS.map(({ page: tabPage, label }) => (
        <button
          key={tabPage}
          id={`${idBase}-tab-${tabPage}`}
          ref={(node) => { refs.current[tabPage] = node; }}
          type="button"
          role="tab"
          aria-label={label}
          title={label}
          aria-selected={page === tabPage}
          aria-controls={`${idBase}-panel`}
          tabIndex={page === tabPage ? 0 : -1}
          onClick={(event) => {
            event.stopPropagation();
            choose(tabPage);
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            event.preventDefault();
            choose(otherInfoPage(tabPage));
          }}
        />
      ))}
    </div>
  );
});

const InfoCard = memo(function InfoCard({ lines, rows, page, select, toggle, tabs = true }: { lines: readonly InfoLine[]; rows: number; page: InfoPage; select: InfoPager["select"]; toggle: InfoPager["toggle"]; tabs?: boolean }) {
  const idBase = useId();
  return (
    <div className="mw-card" data-testid="ladder-info-card" style={{ height: `calc(${rows} * var(--mw-row-h, 24px))` }}>
      <div id={`${idBase}-panel`} className="mw-card-panel" role="tabpanel" aria-labelledby={`${idBase}-tab-${page}`}>
        {lines.map((line, index) => <InfoRow key={index} line={line} onToggle={toggle} />)}
      </div>
      {tabs && <InfoTabs idBase={idBase} page={page} select={select} />}
    </div>
  );
}, (a, b) => a.rows === b.rows && a.page === b.page && a.tabs === b.tabs && a.select === b.select && a.toggle === b.toggle && sameLines(a.lines, b.lines));

export const infoSlot = (lines: readonly InfoLine[], pager: InfoPager) => (rowCount: number): ReactNode => (
  <InfoCard lines={lines} rows={rowCount} page={pager.page} select={pager.select} toggle={pager.toggle} />
);

export const replayInfoSlot = (lines: readonly InfoLine[], pager: InfoPager) => (rowCount: number): ReactNode => (
  <InfoCard lines={lines} rows={rowCount} page={0} select={pager.select} toggle={pager.toggle} tabs={false} />
);

type TradeBoxProps = Pick<LadderTrades, "trades" | "strength" | "hold" | "release"> & {
  readonly previousClose: number | null;
  readonly thresholdWon: number | null;
};

const BoxTrade = memo(function BoxTrade({
  row,
  previousClose,
  thresholdWon,
  fillSell = 0,
}: {
  row: TradeRow;
  previousClose: number | null;
  thresholdWon: number | null;
  fillSell?: number;
}) {
  const highlighted = isTradeHighlighted(row, thresholdWon);
  return (
    <div className="mw-slot mw-trade" data-testid="ladder-trade" data-side={row.side} data-hl={highlighted ? "" : undefined} data-price={row.price} data-beside-fill={fillSell > 0 ? "" : undefined} style={boxFillStyle(fillSell)}>
      <span className="mw-trade-price" data-tone={priceTone(row.price, previousClose)}>{formatPrice(row.price, false)}</span>
      <span className="mw-trade-qty">{formatPrice(row.quantity, false)}</span>
    </div>
  );
});

const INITIAL_BOX_TRADES = 60;
const BOX_TRADE_STEP = 60;
const BOX_EXPAND_THRESHOLD_PX = 120;

const TradeBox = memo(function TradeBox({ trades, strength, hold, release, previousClose, thresholdWon }: TradeBoxProps) {
  const [held, setHeld] = useState(false);
  const [limit, setLimit] = useState(INITIAL_BOX_TRADES);
  const heldRef = useRef(false);
  const releaseRef = useRef(release);
  releaseRef.current = release;
  useEffect(() => () => {
    if (heldRef.current) releaseRef.current();
  }, []);
  const onScroll = (element: HTMLDivElement) => {
    const action = scrollAction(element.scrollTop);
    if ((action === "hold") !== heldRef.current) {
      heldRef.current = action === "hold";
      setHeld(heldRef.current);
      if (!heldRef.current) setLimit(INITIAL_BOX_TRADES);
      (action === "hold" ? hold : release)();
    }
    if (heldRef.current && element.scrollTop + element.clientHeight >= element.scrollHeight - BOX_EXPAND_THRESHOLD_PX) {
      setLimit((current) => (current >= trades.length ? current : Math.min(trades.length, current + BOX_TRADE_STEP)));
    }
  };
  const visibleTrades = trades.length > limit ? trades.slice(0, limit) : trades;
  return (
    <div className="mw-tbox">
      <div className="mw-slot mw-strength" data-testid="ladder-strength"><span className="mw-strength-name" data-short="강도"><i>체결강도</i></span> <b>{formatStrength(strength)}</b></div>
      <div className="mw-tscroll" data-testid="ladder-trades" data-held={held ? "" : undefined} onScroll={(event) => onScroll(event.currentTarget)}>
        {visibleTrades.map((row) => <BoxTrade key={row.key} row={row} previousClose={previousClose} thresholdWon={thresholdWon} />)}
      </div>
    </div>
  );
});

export const tradeSlot = (ladderTrades: LadderTrades, previousClose: number | null, thresholdWon: number | null) => (): ReactNode => (
  <TradeBox trades={ladderTrades.trades} strength={ladderTrades.strength} hold={ladderTrades.hold} release={ladderTrades.release} previousClose={previousClose} thresholdWon={thresholdWon} />
);

const NO_FILL_SELLS: readonly number[] = [];

const ReplayTradeBox = memo(function ReplayTradeBox({
  trades,
  previousClose,
  thresholdWon,
  fillSells,
}: {
  readonly trades: readonly TradeRow[];
  readonly previousClose: number | null;
  readonly thresholdWon: number | null;
  readonly fillSells: readonly number[];
}) {
  const besideFills = fillSells.some((quantity) => quantity > 0) ? trades.slice(0, fillSells.length) : trades;
  return (
    <div className="mw-tbox">
      <div className="mw-tscroll" data-testid="ladder-trades">
        {besideFills.map((row, index) => <BoxTrade key={index} row={row} previousClose={previousClose} thresholdWon={thresholdWon} fillSell={fillSells[index] ?? 0} />)}
      </div>
    </div>
  );
}, (a, b) => a.trades === b.trades && a.previousClose === b.previousClose && a.thresholdWon === b.thresholdWon && a.fillSells.length === b.fillSells.length && a.fillSells.every((quantity, index) => quantity === b.fillSells[index]));

export const replayTradeSlot = (trades: readonly TradeRow[], previousClose: number | null, thresholdWon: number | null) => (_rowCount?: number, fillSells: readonly number[] = NO_FILL_SELLS): ReactNode => (
  <ReplayTradeBox trades={trades} previousClose={previousClose} thresholdWon={thresholdWon} fillSells={fillSells} />
);
