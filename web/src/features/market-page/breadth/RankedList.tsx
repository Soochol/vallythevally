import { type CSSProperties, memo, useCallback, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../../api/generated/SymbolCode";
import { useSelectionStore } from "../../../stores/selection";
import { useVenue } from "../../../stores/ui";
import { DAY_FROM_MINUTE, EXTENDED_CLOSE_MINUTE, REGULAR_CLOSE_MINUTE, type StoryLine, storyLines } from "../../home/storyLine";
import { SymbolMark } from "../../list/SymbolMark";
import { useSendSymbol } from "../../pages/sendSymbol";
import { RANK_UNLISTED_TEXT } from "../../phone-rank/rankModel";
import { OverlayScrollbar } from "../../ui/OverlayScrollbar";
import { useWatchDay } from "../../watch/useWatchDay";
import { toneOf } from "../marketFormat";
import type { RankedStock } from "./rankedStocks";

const FIRST_SHOWN = 10;
const LAST_DELAYED = 12;
const LINE_WIDTH = 132;
const LINE_HEIGHT = 28;
const LINE_ROOM = 3;
const END_SLACK = 4;
const NO_CODES: readonly SymbolCode[] = [];

function DayLine({ line, rate, closeMinute }: { readonly line: StoryLine | undefined; readonly rate: number | null; readonly closeMinute: number }) {
  if (line === undefined || line.length < 2 || rate === null) return <span className="bd-day" />;
  const rates = line.map((point) => point.rate);
  const [low, high] = [Math.min(0, ...rates), Math.max(0, ...rates)];
  const x = (minute: number) => (((minute - DAY_FROM_MINUTE) / (closeMinute - DAY_FROM_MINUTE)) * LINE_WIDTH).toFixed(1);
  const y = (each: number) => (LINE_ROOM + ((high - each) / (high - low || 1)) * (LINE_HEIGHT - 2 * LINE_ROOM)).toFixed(1);
  const path = line.map((point) => `${x(point.minute)} ${y(point.rate)}`).join("L");
  return (
    <svg className="bd-day" viewBox={`0 0 ${LINE_WIDTH} ${LINE_HEIGHT}`} preserveAspectRatio="none" aria-hidden="true" data-tone={toneOf(rate)}>
      <line x1={0} x2={LINE_WIDTH} y1={y(0)} y2={y(0)} />
      <path className="bd-day-area" d={`M${x(line[0]!.minute)} ${y(0)}L${path}L${x(line.at(-1)!.minute)} ${y(0)}Z`} />
      <path className="bd-day-line" d={`M${path}`} />
    </svg>
  );
}

interface RowProps {
  readonly stock: RankedStock;
  readonly at: number;
  readonly line: StoryLine | undefined;
  readonly closeMinute: number;
  readonly onPoint: (at: number) => void;
  readonly onPick: (stock: RankedStock) => void;
}

const Row = memo(function Row({ stock, at, line, closeMinute, onPoint, onPick }: RowProps) {
  const [second, third] = stock.rest;
  return (
    <li style={{ "--bd-delay": Math.min(at, LAST_DELAYED) } as CSSProperties}>
      <button
        type="button"
        className="bd-row num"
        data-home-symbol={stock.code}
        data-opens-chart=""
        onPointerEnter={(event) => event.pointerType !== "touch" && onPoint(at)}
        onClick={() => onPick(stock)}
      >
        <span className="bd-rank">{at + 1}</span>
        <SymbolMark code={stock.code} name={stock.name} size="list" />
        <span className="bd-who">
          <strong>{stock.name}</strong>
          <small>{stock.words}</small>
        </span>
        <b data-tone={stock.lead.tone}>{stock.lead.text}</b>
        <DayLine line={line} rate={stock.rate} closeMinute={closeMinute} />
        <span className="bd-figure" data-tone={second.tone}>
          {second.text}
        </span>
        <span className="bd-figure" data-tone={third.tone}>
          {third.text}
        </span>
        <span className="bd-words" data-explained={stock.explained}>
          {stock.words}
        </span>
      </button>
    </li>
  );
});

export function RankedList({ stocks, signedIn, seen, onPoint }: { readonly stocks: readonly RankedStock[]; readonly signedIn: boolean; readonly seen: boolean; readonly onPoint?: (code: SymbolCode | null) => void }) {
  const send = useSendSymbol();
  const scroller = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const [moreBelow, setMoreBelow] = useState(true);
  const [pointedAt, setPointedAt] = useState<number | null>(null);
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

  const pointedCode = pointedAt === null ? null : (shown[pointedAt]?.code ?? null);
  const point = (at: number | null) => {
    setPointedAt(at);
    onPoint?.(at === null ? null : (shown[at]?.code ?? null));
  };
  const pointRow = useRef(point);
  pointRow.current = point;
  const onRow = useCallback((at: number) => pointRow.current(at), []);

  const toggle = () => {
    setOpened(!opened);
    setMoreBelow(true);
    point(null);
  };

  return (
    <>
      <div className="bd-list" data-opened={scrolls} data-more={scrolls && moreBelow} data-plain={!signedIn} onPointerLeave={() => point(null)}>
        <div
          ref={scroller}
          className="bd-scroll"
          onScroll={({ currentTarget: box }) => setMoreBelow(box.scrollTop + box.clientHeight < box.scrollHeight - END_SLACK)}
        >
          <span className="bd-plate" aria-hidden="true" data-shown={pointedCode !== null} style={{ "--bd-at": pointedAt ?? 0 } as CSSProperties} />
          <ol aria-label="종목">
            {shown.map((stock, at) => (
              <Row key={stock.code} stock={stock} at={at} line={lines.get(stock.code)} closeMinute={closeMinute} onPoint={onRow} onPick={pick} />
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
    </>
  );
}
