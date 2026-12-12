import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { densitySpec } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { RateBadge, listRowFill } from "../list/listRow";
import { NarrowHiddenNote } from "../list/NarrowHidden";
import { useFitted } from "../list/useFitted";
import { type Column, RANK_WIDTH, columnsFor, fitRankingColumns, placesOf } from "./rankingColumns";
import { findRankingRowElement, type RankingActiveRowStore } from "./rankingKeys";
import { RANKING_NAME } from "../../layout/windows/rankingKinds";
import { RankingRowMenu, type RankingMenuState } from "./RankingRowMenu";
import { symbolDragProps } from "../../stores/symbolDrag";
import { TableHead } from "../ui/ColHead";

interface Props {
  windowId?: WindowId | null;
  ranking: Ranking;
  rows: readonly RankingRow[];
  activeRow: RankingActiveRowStore;
  onChoose(row: RankingRow): void;
  onOpenInCell(row: RankingRow): void;
  onNearEnd(): void;
  scroller: React.RefObject<HTMLDivElement | null>;
}

const NEAR_END_PX = 48;
const KEY_SHORTCUTS = "ArrowUp ArrowDown Home End Enter Shift+F10";

const columnWidth = (column: Column, last: boolean, edgePx: number, gapPx: number) => gapPx + column.width + (last ? edgePx : 0);

function ValueCell({ column, row }: { column: Column; row: RankingRow }) {
  const cell = column.cell(row);
  if (column.rate && cell.text !== "—") return <RateBadge direction={cell.tone === "up" || cell.tone === "down" ? cell.tone : "flat"}>{cell.text}</RateBadge>;
  return <>{cell.text}</>;
}

function useIsActiveRankingRow(activeRow: RankingActiveRowStore, code: SymbolCode): boolean {
  const subscribe = useCallback((listener: () => void) => activeRow.subscribe(code, listener), [activeRow, code]);
  return useSyncExternalStore(subscribe, () => activeRow.isActive(code));
}

interface RowProps {
  windowId: WindowId | null;
  row: RankingRow;
  columns: readonly Column[];
  hidden: readonly Column[];
  activeRow: RankingActiveRowStore;
  onChoose(row: RankingRow): void;
  onOpenMenu(code: SymbolCode, x: number, y: number): void;
}

function RankingTableRowFrame({ windowId, row, columns, hidden, activeRow, onChoose, onOpenMenu }: RowProps) {
  const active = useIsActiveRankingRow(activeRow, row.code);
  const places = placesOf(row);
  return (
    <tr
      tabIndex={-1}
      data-testid="ranking-row"
      data-code={row.code}
      data-listed={row.listed}
      data-active={active || undefined}
      aria-current={active ? "true" : undefined}
      className={`rk-line ${listRowFill(active)} ${row.listed ? "" : "rk-unlisted"}`}
      {...symbolDragProps({ code: row.code, name: row.name, sourceWindow: windowId })}
      onClick={() => onChoose(row)}
      onContextMenu={(e) => { e.preventDefault(); onOpenMenu(row.code, e.clientX, e.clientY); }}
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
}

const RankingTableRow = memo(RankingTableRowFrame);

export function RankingTable({ windowId = null, ranking, rows, activeRow, onChoose, onOpenInCell, onNearEnd, scroller }: Props) {
  const density = useDensity();
  const { winPadXPx, winPadXsPx } = densitySpec(density);
  const all = useMemo(() => columnsFor(ranking), [ranking]);
  const fit = useCallback(
    (chosen: readonly Column[], width: number) => fitRankingColumns(ranking.kind, chosen, width, winPadXPx, winPadXsPx),
    [ranking.kind, winPadXPx, winPadXsPx],
  );
  const { shown: columns, hidden } = useFitted(scroller, all, fit);
  const table = useRef<HTMLTableElement>(null);
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const [menu, setMenu] = useState<RankingMenuState | null>(null);
  const menuRow = menu && rows.find((row) => row.code === menu.code);
  useEffect(() => { if (menu && !menuRow) setMenu(null); }, [menu, menuRow]);
  const openMenu = useCallback((code: SymbolCode, x: number, y: number) => {
    const rowElement = findRankingRowElement(table.current, code);
    rowElement?.focus({ preventScroll: true });
    menuFocusRef.current = rowElement ?? scroller.current;
    setMenu({ code, kind: "actions", x, y });
  }, [scroller]);
  return (
    <div
      ref={scroller}
      className="rk-scroll"
      tabIndex={0}
      data-chart-control
      aria-label="순위 표"
      aria-keyshortcuts={KEY_SHORTCUTS}
      data-testid="ranking-scroll"
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing) return;
        const targetRow = e.target instanceof Element ? e.target.closest<HTMLElement>("tbody tr[data-code]") : null;
        let code: SymbolCode | null = null;
        let line: HTMLElement | null = null;
        if (targetRow && table.current?.contains(targetRow)) {
          code = targetRow.dataset.code ?? null;
          line = targetRow;
        } else if (e.target === e.currentTarget) {
          code = activeRow.get();
          line = code === null ? null : findRankingRowElement(table.current, code);
        } else {
          return;
        }
        if (code === null) return;
        const row = rows.find((candidate) => candidate.code === code);
        if (!row) return;
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          if (!line) return;
          e.preventDefault();
          const box = line.getBoundingClientRect();
          openMenu(row.code, box.x, box.bottom);
          return;
        }
        if (e.key === "Enter" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
          e.preventDefault();
          onChoose(row);
        }
      }}
      onScroll={(e) => {
        const box = e.currentTarget;
        if (box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX) onNearEnd();
      }}
    >
      <table ref={table} className="rk-table" aria-label={`${RANKING_NAME[ranking.kind]} 순위`}>
        <colgroup>
          <col style={{ width: winPadXPx + RANK_WIDTH }} />
          <col />
          {columns.map((c, i) => <col key={c.key} style={{ width: columnWidth(c, i === columns.length - 1, winPadXPx, winPadXsPx) }} />)}
        </colgroup>
        <TableHead>
          <tr>
            <th scope="col" className="rk-rank">#</th>
            <th scope="col" className="rk-name">종목<NarrowHiddenNote labels={hidden.map((c) => c.label)} /></th>
            {columns.map((c) => (
              <th key={c.key} scope="col" className="rk-num" title={c.label}>{c.label}</th>
            ))}
          </tr>
        </TableHead>
        <tbody>
          {rows.map((row) => (
            <RankingTableRow
              key={row.code}
              windowId={windowId}
              row={row}
              columns={columns}
              hidden={hidden}
              activeRow={activeRow}
              onChoose={onChoose}
              onOpenMenu={openMenu}
            />
          ))}
        </tbody>
      </table>
      {menu && menuRow && (
        <RankingRowMenu
          row={menuRow}
          menu={menu}
          root={table}
          focusTarget={menuFocusRef}
          onOpen={() => onOpenInCell(menuRow)}
          onWatchlists={() => {
            menuFocusRef.current = findRankingRowElement(table.current, menu.code) ?? scroller.current;
            setMenu({ ...menu, kind: "watchlists" });
          }}
          onBack={() => {
            menuFocusRef.current = findRankingRowElement(table.current, menu.code) ?? scroller.current;
            setMenu({ ...menu, kind: "actions" });
          }}
          onClose={() => setMenu((current) => current === menu ? null : current)}
        />
      )}
    </div>
  );
}
