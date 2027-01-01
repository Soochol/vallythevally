import { type CSSProperties, memo, useCallback, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../../api/generated/SymbolCode";
import { useSelectionStore } from "../../../stores/selection";
import { useVenue } from "../../../stores/ui";
import { EXTENDED_CLOSE_MINUTE, REGULAR_CLOSE_MINUTE, storyLines } from "../../home/storyLine";
import { SymbolMark } from "../../list/SymbolMark";
import { useSendSymbol } from "../../pages/sendSymbol";
import { RANK_UNLISTED_TEXT } from "../../phone-rank/rankModel";
import { OverlayScrollbar } from "../../ui/OverlayScrollbar";
import { useWatchDay } from "../../watch/useWatchDay";
import { signedRate, toneOf } from "../marketFormat";
import type { RankedStock } from "./rankedStocks";
import { StockDay } from "./StockDay";

const FIRST_SHOWN = 10;
const LAST_DELAYED = 12;
const END_SLACK = 4;
const NO_CODES: readonly SymbolCode[] = [];

interface RowProps {
  readonly stock: RankedStock;
  readonly at: number;
  readonly chosen: boolean;
  readonly onPoint: (code: SymbolCode) => void;
  readonly onPick: (stock: RankedStock) => void;
}

const Row = memo(function Row({ stock, at, chosen, onPoint, onPick }: RowProps) {
  return (
    <li style={{ "--bd-delay": Math.min(at, LAST_DELAYED) } as CSSProperties}>
      <button
        type="button"
        className="bd-row num"
        data-home-symbol={stock.code}
        data-opens-chart=""
        aria-current={chosen}
        onPointerEnter={(event) => event.pointerType !== "touch" && onPoint(stock.code)}
        onFocus={() => onPoint(stock.code)}
        onClick={() => onPick(stock)}
      >
        <span className="bd-rank">{at + 1}</span>
        <SymbolMark code={stock.code} name={stock.name} size="list" />
        <span className="bd-who">
          <strong>{stock.name}</strong>
          <small data-explained={stock.explained}>{stock.words}</small>
        </span>
        <b data-tone={stock.rate === null ? undefined : toneOf(stock.rate)}>{stock.rate === null ? "—" : signedRate(stock.rate)}</b>
        <span className="bd-right bd-figure">{stock.measure}</span>
      </button>
    </li>
  );
});

export function RankedList({ stocks, measure, signedIn, seen }: { readonly stocks: readonly RankedStock[]; readonly measure: string; readonly signedIn: boolean; readonly seen: boolean }) {
  const send = useSendSymbol();
  const scroller = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const [moreBelow, setMoreBelow] = useState(true);
  const [pointedCode, setPointedCode] = useState<SymbolCode | null>(null);
  const codes = useMemo(() => (signedIn ? stocks.flatMap((stock) => (stock.listed ? stock.code : [])) : NO_CODES), [stocks, signedIn]);
  const day = useWatchDay(codes, signedIn && seen);
  const closeMinute = useVenue() === "krx" ? REGULAR_CLOSE_MINUTE : EXTENDED_CLOSE_MINUTE;
  const lines = useMemo(() => storyLines(stocks.flatMap((stock) => (stock.rate === null ? [] : [{ ...stock, rate: stock.rate }])), day, closeMinute), [stocks, day, closeMinute]);
  const long = stocks.length > FIRST_SHOWN;
  const scrolls = long && opened;
  const shown = scrolls ? stocks : stocks.slice(0, FIRST_SHOWN);

  const pick = useCallback(
    (stock: RankedStock) => {
      if (stock.listed) send({ code: stock.code, name: stock.name });
      else useSelectionStore.getState().showToast(RANK_UNLISTED_TEXT);
    },
    [send],
  );

  const chosenAt = Math.max(0, shown.findIndex(({ code }) => code === pointedCode));
  const chosen = shown[chosenAt];
  const toggle = () => {
    setOpened(!opened);
    setMoreBelow(true);
    setPointedCode(null);
  };

  return (
    <div className="bd-ranking" data-plain={!signedIn}>
      <div>
        <div className="bd-list" data-opened={scrolls} data-more={scrolls && moreBelow}>
          <div className="bd-row bd-head ui-colhead" data-surface="page" aria-hidden="true">
            <span />
            <span />
            <span>종목</span>
            <span className="bd-right">등락률</span>
            <span className="bd-right bd-figure">{measure}</span>
          </div>
          <div
            ref={scroller}
            className="bd-scroll"
            onScroll={({ currentTarget: box }) => setMoreBelow(box.scrollTop + box.clientHeight < box.scrollHeight - END_SLACK)}
          >
            <span className="bd-plate" aria-hidden="true" style={{ "--bd-at": chosenAt } as CSSProperties} />
            <ol aria-label="종목">
              {shown.map((stock, at) => (
                <Row key={stock.code} stock={stock} at={at} chosen={at === chosenAt} onPoint={setPointedCode} onPick={pick} />
              ))}
            </ol>
          </div>
          {scrolls && <OverlayScrollbar scroller={scroller} />}
        </div>
        {long && (
          <button type="button" className="bd-more" aria-expanded={opened} onClick={toggle}>
            {opened ? "접기" : "더 보기"}
            <svg viewBox="0 0 10 6" aria-hidden="true">
              <path d="M1 1l4 4 4-4" />
            </svg>
          </button>
        )}
      </div>
      {signedIn && chosen !== undefined && <StockDay stock={chosen} measure={measure} line={lines.get(chosen.code)} received={day.lines.size > 0} closeMinute={closeMinute} />}
    </div>
  );
}
