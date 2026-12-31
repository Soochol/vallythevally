import { type CSSProperties, memo, useEffect, useMemo, useRef } from "react";
import { LOAD_AHEAD_ROWS } from "../../feed/tradeTape";
import { formatPrice } from "../../lib/format";
import { withSign } from "../market-window/format";
import { priceTone } from "../market-window/PriceLadder";
import { useWindowedRows } from "../market-window/useWindowedRows";
import { ColHead } from "../ui/ColHead";
import { TextButton } from "../ui/WindowRows";
import { boldKeys, type ColumnWidths, nonZeroChangeLines, type ProgramLine, type ProgramOlderBottom, type ProgramRow, rowsOf, widestSoFar } from "./program";

const quantityFormat = new Intl.NumberFormat("ko-KR");

const priceText = (row: ProgramRow): string => (row.price === null ? "—" : formatPrice(row.price, false));
const changeText = (row: ProgramRow): string => withSign(row.netQtyChange, quantityFormat.format(Math.abs(row.netQtyChange)));

function useWidestColumns(rows: readonly ProgramRow[]): ColumnWidths {
  const widest = useRef<ColumnWidths>([0, 0, 0]);
  return useMemo(() => {
    let next = widest.current;
    for (const row of rows) next = widestSoFar(next, [row.time, priceText(row), changeText(row)]);
    widest.current = next;
    return next;
  }, [rows]);
}

const TONE_CLASS = { up: "mw-up", down: "mw-down", flat: undefined } as const;

const NO_OLDER: ProgramOlderBottom = { kind: "end" };

export const ProgramTable = memo(function ProgramTable({
  lines,
  previousClose,
  bottom = NO_OLDER,
  onMore,
  droppedLines = 0,
}: {
  lines: readonly ProgramLine[];
  previousClose: number | null;
  bottom?: ProgramOlderBottom;
  onMore?: (cursor: string) => void;
  droppedLines?: number;
}) {
  const visible = useMemo(() => nonZeroChangeLines(lines).reverse(), [lines]);
  const rows = useMemo(() => rowsOf(visible), [visible]);
  const bold = useMemo(() => boldKeys(rows), [rows]);
  const widths = useWidestColumns(rows);
  const windowed = useWindowedRows(visible.length);
  const style = { "--pg-time": `${widths[0]}ch`, "--pg-change": `${widths[2]}ch` } as CSSProperties;
  const truncatedText = droppedLines > 0 ? `이전 ${droppedLines}줄은 보이지 않습니다` : "이전 줄 중 일부는 보이지 않습니다";
  const showsCut = droppedLines > 0 || bottom.kind === "cut" || (bottom.kind === "more" && onMore === undefined);
  const moreCursor = bottom.kind === "more" ? bottom.cursor : null;
  useEffect(() => {
    if (moreCursor === null || onMore === undefined) return;
    if (windowed.range.end >= visible.length - LOAD_AHEAD_ROWS) onMore(moreCursor);
  }, [moreCursor, onMore, windowed.range.end, visible.length]);
  return (
    <div className="pg-table" role="table" aria-label="프로그램 체결" style={style}>
      <ColHead className="pg-tr pg-th" role="row"><span role="columnheader">시각</span><span role="columnheader" className="pg-price pg-num">현재가</span><span role="columnheader" className="pg-num">순매수 증감</span></ColHead>
      <div ref={windowed.scroller} className="pg-body" onScroll={windowed.onScroll}>
        <div ref={windowed.list} className="pg-rows" style={windowed.spacing}>
          {visible.slice(windowed.range.start, windowed.range.end).map((line) =>
            line.kind === "gap" ? (
              <div key={line.key} className="pg-gap" role="row" data-testid="program-gap" title={`${line.time} 끊김 · 연결이 끊겼다 이어진 사이는 비어 있습니다`}>
                <span className="pg-gap-label">{line.time} 끊김<span className="pg-gap-detail"> · 이 사이 비어 있음</span></span>
              </div>
            ) : (
              <div key={line.row.key} className="pg-tr" role="row" data-testid="program-row" data-source={line.row.source} data-hl={bold.has(line.row.key) ? "" : undefined} data-side={line.row.netQtyChange > 0 ? "buy" : "sell"} title={`${line.row.time} · 현재가 ${priceText(line.row)}`}>
                <span role="cell" className="pg-time">{line.row.time}</span>
                <span role="cell" className={`pg-price pg-num ${line.row.price === null ? "" : TONE_CLASS[priceTone(line.row.price, previousClose)] ?? ""}`}>{priceText(line.row)}</span>
                <span role="cell" className="pg-change pg-num" data-testid="program-change">
                  <em className={line.row.netQtyChange > 0 ? "mw-up" : line.row.netQtyChange < 0 ? "mw-down" : undefined}>{changeText(line.row)}</em>
                </span>
              </div>
            ),
          )}
        </div>
        {showsCut ? (
          <div className="pg-truncated" data-testid="program-truncated" title={truncatedText}>
            <span className="pg-truncated-label">{truncatedText}</span>
          </div>
        ) : bottom.kind === "loading" ? (
          <div className="pg-older" data-testid="program-older" data-state="loading">
            <span className="pg-truncated-label">이전 줄 불러오는 중</span>
          </div>
        ) : bottom.kind === "failed" ? (
          <div className="pg-older" data-testid="program-older" data-state="failed">
            <span className="pg-truncated-label">이전 줄을 불러오지 못했습니다</span>
            <TextButton onClick={() => onMore?.(bottom.cursor)}>다시 시도</TextButton>
          </div>
        ) : null}
      </div>
    </div>
  );
});
