import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { densitySpec } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { LIST_COLUMN_GAP, LIST_MARK_WIDTH, listRowFill } from "../list/listRow";
import { SymbolMark } from "../list/SymbolMark";
import { useFitted } from "../list/useFitted";
import { type Column, RANK_WIDTH, type RankingLine, type RankingPart, fitRankingParts, placesOf, rankingLine, rankingQuoteWidth } from "./rankingColumns";
import { findRankingRowElement, type RankingActiveRowStore } from "./rankingKeys";
import { RANKING_NAME } from "../../layout/windows/rankingKinds";
import { RankingRowMenu, type RankingMenuState } from "./RankingRowMenu";
import { symbolDragProps } from "../../stores/symbolDrag";

interface Props {
  windowId?: WindowId | null;
  ranking: Ranking;
  rows: readonly RankingRow[];
  activeRow: RankingActiveRowStore;
  onChoose(row: RankingRow): void;
  onNearEnd(): void;
  scroller: React.RefObject<HTMLDivElement | null>;
}

const NEAR_END_PX = 48;
const KEY_SHORTCUTS = "ArrowUp ArrowDown Home End Enter Shift+F10";

const PARTS: readonly RankingPart[] = ["mark", "rank", "quote"];
const PARTS_WITH_CHANGE: readonly RankingPart[] = [...PARTS, "change"];

function Figure({ column, row }: { column: Column; row: RankingRow }) {
  const cell = column.cell(row);
  return <span data-col={column.key} title={column.label} className={`rk-tone-${cell.tone}`}>{cell.text}</span>;
}

function useIsActiveRankingRow(activeRow: RankingActiveRowStore, code: SymbolCode): boolean {
  const subscribe = useCallback((listener: () => void) => activeRow.subscribe(code, listener), [activeRow, code]);
  return useSyncExternalStore(subscribe, () => activeRow.isActive(code));
}

interface RowProps {
  windowId: WindowId | null;
  row: RankingRow;
  line: RankingLine;
  parts: readonly RankingPart[];
  activeRow: RankingActiveRowStore;
  onChoose(row: RankingRow): void;
  onOpenMenu(code: SymbolCode, x: number, y: number): void;
}

function RankingTableRowFrame({ windowId, row, line, parts, activeRow, onChoose, onOpenMenu }: RowProps) {
  const active = useIsActiveRankingRow(activeRow, row.code);
  const places = placesOf(row);
  const withChange = parts.includes("change");
  const withQuote = parts.includes("quote");
  const untold = [
    ...(withQuote ? [] : [line.price, line.rate]),
    ...(withChange ? [] : [line.change]),
    ...line.rest,
  ].flatMap((column) => column ?? []);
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
      {parts.includes("mark") && <td><SymbolMark code={row.code} name={row.name} size="row" /></td>}
      {parts.includes("rank") && (
        <td className="rk-rank">
          <span>{row.rank}</span>
          {places && <small className={`rk-tone-${places.tone}`} data-testid="ranking-places">{places.text}</small>}
        </td>
      )}
      <td className="rk-name">
        <b title={[row.name, ...untold.map((c) => `${c.label} ${c.cell(row).text}`)].join("\n")}>{row.name}</b>
        {line.basis && <small><Figure column={line.basis} row={row} /></small>}
      </td>
      {withQuote && (
        <td className="rk-quote">
          <Figure column={line.price} row={row} />
          {line.rate && (
            <small>
              {withChange && line.change && <Figure column={line.change} row={row} />}
              <Figure column={line.rate} row={row} />
            </small>
          )}
        </td>
      )}
    </tr>
  );
}

const RankingTableRow = memo(RankingTableRowFrame);

export function RankingTable({ windowId = null, ranking, rows, activeRow, onChoose, onNearEnd, scroller }: Props) {
  const density = useDensity();
  const { winPadXPx } = densitySpec(density);
  const line = useMemo(() => rankingLine(ranking), [ranking]);
  const fit = useCallback((chosen: readonly RankingPart[], width: number) => fitRankingParts(chosen, width, winPadXPx), [winPadXPx]);
  const { shown: parts } = useFitted(scroller, line.change === null ? PARTS : PARTS_WITH_CHANGE, fit);
  const withMark = parts.includes("mark");
  const withRank = parts.includes("rank");
  const withQuote = parts.includes("quote");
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
          {withMark && <col style={{ width: winPadXPx + LIST_MARK_WIDTH }} />}
          {withRank && <col style={{ width: (withMark ? LIST_COLUMN_GAP : winPadXPx) + RANK_WIDTH }} />}
          <col />
          {withQuote && <col style={{ width: LIST_COLUMN_GAP + rankingQuoteWidth(parts.includes("change")) + winPadXPx }} />}
        </colgroup>
        <thead className="sr-only">
          <tr>
            {withRank && <th scope="col" colSpan={withMark ? 2 : 1}>순위</th>}
            <th scope="col">{line.basis ? `종목 · ${line.basis.label}` : "종목"}</th>
            {withQuote && <th scope="col">{[line.price, line.rate].flatMap((c) => c?.label ?? []).join(" · ")}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <RankingTableRow
              key={row.code}
              windowId={windowId}
              row={row}
              line={line}
              parts={parts}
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
