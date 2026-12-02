import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { LIST_COLUMN_GAP, LIST_EDGE, RateBadge, listRowFill } from "../list/listRow";
import { NarrowHiddenNote } from "../list/NarrowHidden";
import { useFitted } from "../list/useFitted";
import { useListCursor } from "../list/useListCursor";
import { type Column, RANK_WIDTH, columnsFor, fitRankingColumns, placesOf } from "./rankingColumns";
import { RANKING_NAME } from "./rankingKinds";
import { RankingRowMenu, type RankingMenuState } from "./RankingRowMenu";
import { symbolDragProps } from "../../stores/symbolDrag";

interface Props {
  windowId?: WindowId | null;
  ranking: Ranking;
  rows: readonly RankingRow[];
  cursor: SymbolCode | null;
  watched: SymbolCode | null;
  onChoose(row: RankingRow): void;
  onOpenInCell(row: RankingRow): void;
  onCursor(code: SymbolCode): void;
  onNearEnd(): void;
  scroller: React.RefObject<HTMLDivElement | null>;
}

const NEAR_END_PX = 48;

const columnWidth = (column: Column, last: boolean) => LIST_COLUMN_GAP + column.width + (last ? LIST_EDGE : 0);

function ValueCell({ column, row }: { column: Column; row: RankingRow }) {
  const cell = column.cell(row);
  if (column.rate && cell.text !== "—") return <RateBadge direction={cell.tone === "up" || cell.tone === "down" ? cell.tone : "flat"}>{cell.text}</RateBadge>;
  return <>{cell.text}</>;
}

export function RankingTable({ windowId = null, ranking, rows, cursor, watched, onChoose, onOpenInCell, onCursor, onNearEnd, scroller }: Props) {
  const all = useMemo(() => columnsFor(ranking), [ranking]);
  const fit = useCallback((chosen: readonly Column[], width: number) => fitRankingColumns(ranking.kind, chosen, width), [ranking.kind]);
  const { shown: columns, hidden } = useFitted(scroller, all, fit);
  const table = useRef<HTMLTableElement>(null);
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const [menu, setMenu] = useState<RankingMenuState | null>(null);
  const menuRow = menu && rows.find((row) => row.code === menu.code);
  useEffect(() => { if (menu && !menuRow) setMenu(null); }, [menu, menuRow]);
  const openMenu = (code: SymbolCode, x: number, y: number) => {
    menuFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : scroller.current;
    setMenu({ code, kind: "actions", x, y });
  };
  const { onKeyDown, keyShortcuts } = useListCursor({
    items: rows,
    keyOf: (row) => row.code,
    cursor,
    onCursor,
    onActivate: onChoose,
    onContextMenu: (row, box) => openMenu(row.code, box.x, box.bottom),
    container: table,
    rowSelector: "tbody tr",
    rowAttribute: "data-code",
  });
  return (
    <div
      ref={scroller}
      className="rk-scroll"
      tabIndex={0}
      data-chart-control
      aria-label="순위 표"
      aria-keyshortcuts={keyShortcuts}
      data-testid="ranking-scroll"
      onKeyDown={onKeyDown}
      onScroll={(e) => {
        const box = e.currentTarget;
        if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX) onNearEnd();
      }}
    >
      <table ref={table} className="rk-table" aria-label={`${RANKING_NAME[ranking.kind]} 순위`}>
        <colgroup>
          <col style={{ width: LIST_EDGE + RANK_WIDTH }} />
          <col />
          {columns.map((c, i) => <col key={c.key} style={{ width: columnWidth(c, i === columns.length - 1) }} />)}
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className="rk-rank">#</th>
            <th scope="col" className="rk-name">종목<NarrowHiddenNote labels={hidden.map((c) => c.label)} /></th>
            {columns.map((c) => (
              <th key={c.key} scope="col" className="rk-num" title={c.label}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const places = placesOf(row);
            return (
              <tr
                key={row.code}
                data-testid="ranking-row"
                data-code={row.code}
                data-listed={row.listed}
                data-active={row.code === watched || undefined}
                aria-selected={row.code === cursor}
                aria-current={row.code === watched ? "true" : undefined}
                className={`rk-line ${listRowFill(row.code === watched)} ${row.listed ? "" : "rk-unlisted"} ${row.code === cursor ? "rk-cursor" : ""}`}
                {...symbolDragProps({ code: row.code, name: row.name, sourceWindow: windowId })}
                onClick={() => onChoose(row)}
                onContextMenu={(e) => { e.preventDefault(); openMenu(row.code, e.clientX, e.clientY); }}
              >
                <td className="rk-rank">
                  <span>{row.rank}</span>
                  {places && <small className={`rk-tone-${places.tone}`} data-testid="ranking-places">{places.text}</small>}
                </td>
                <td className="rk-name">
                  <b title={[`${row.name} ${row.code}`, ...hidden.map((c) => `${c.label} ${c.cell(row).text}`)].join("\n")}>{row.name}</b>
                </td>
                {columns.map((c) => (
                  <td key={c.key} data-col={c.key} className={`rk-num ${c.rate ? "" : `rk-tone-${c.cell(row).tone}`}`}>
                    <ValueCell column={c} row={row} />
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {menu && menuRow && <RankingRowMenu row={menuRow} menu={menu} root={table} focusTarget={menuFocusRef} onOpen={() => onOpenInCell(menuRow)}
        onWatchlists={() => setMenu({ ...menu, kind: "watchlists" })}
        onBack={() => setMenu({ ...menu, kind: "actions" })}
        onClose={() => setMenu((current) => current === menu ? null : current)} />}
    </div>
  );
}
