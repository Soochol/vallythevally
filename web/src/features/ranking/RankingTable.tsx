import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WindowId } from "../../layout/kinds";
import { densitySpec } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { LIST_COLUMN_GAP, LIST_MARK_WIDTH } from "../list/listRow";
import { SymbolMark } from "../list/SymbolMark";
import { useFitted } from "../list/useFitted";
import { RankDayBackdrop, RankDayLine } from "./RankDayLine";
import { type Column, extraColumn, RANK_WIDTH, type RankingLine, type RankingPart, RANKING_EXTRA_WIDTH, RANKING_QUOTE_WIDTH, fitRankingParts, rankingLine } from "./rankingColumns";
import { findRankingRowElement, type RankingActiveRowStore } from "./rankingKeys";
import { RANKING_NAME } from "../../layout/windows/rankingKinds";
import { RankingRowMenu, type RankingMenuState } from "./RankingRowMenu";
import { symbolDragProps } from "../../stores/symbolDrag";
import { useRowGlide } from "../list/useRowGlide";

interface Props {
  windowId?: WindowId | null;
  ranking: Ranking;
  rows: readonly RankingRow[];
  activeRow: RankingActiveRowStore;
  lined: boolean;
  onChoose(row: RankingRow): void;
  onShowFlow?(code: SymbolCode): void;
  onNearEnd(): void;
  scroller: React.RefObject<HTMLDivElement | null>;
}

const NEAR_END_PX = 48;
const KEY_SHORTCUTS = "ArrowUp ArrowDown Home End Enter Shift+F10";

const ROW_INSET_PX = 4;

const PARTS: readonly RankingPart[] = ["rank", "mark", "extra", "quote"];
const LINED_PARTS: readonly RankingPart[] = ["rank", "mark", "line", "extra", "quote"];
const NAME_WIDTH_BESIDE_LINE = "clamp(92px, calc(40cqw - 76px), 150px)";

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
  lined: boolean;
  activeRow: RankingActiveRowStore;
  onChoose(row: RankingRow): void;
  onOpenMenu(code: SymbolCode, x: number, y: number): void;
}

function RankingTableRowFrame({ windowId, row, line, parts, lined, activeRow, onChoose, onOpenMenu }: RowProps) {
  const active = useIsActiveRankingRow(activeRow, row.code);
  const withQuote = parts.includes("quote");
  const extra = parts.includes("extra") ? extraColumn(line) : null;
  const untold = [
    ...(withQuote ? [] : [line.basis, line.support]),
    ...line.rest.filter((column) => column !== extra),
  ].flatMap((column) => column ?? []);
  return (
    <tr
      tabIndex={-1}
      data-testid="ranking-row"
      data-code={row.code}
      data-listed={row.listed}
      data-active={active || undefined}
      aria-current={active ? "true" : undefined}
      className={`rk-line ${row.listed ? "" : "rk-unlisted"}`}
      {...symbolDragProps({ code: row.code, name: row.name, sourceWindow: windowId })}
      onClick={() => onChoose(row)}
      onContextMenu={(e) => { e.preventDefault(); onOpenMenu(row.code, e.clientX, e.clientY); }}
    >
      {parts.includes("rank") && <td className="rk-rank">{row.rank}</td>}
      {parts.includes("mark") && <td><SymbolMark code={row.code} name={row.name} /></td>}
      <td className="rk-name">
        {lined && !parts.includes("line") && <RankDayBackdrop row={row} />}
        <b title={[row.name, ...untold.map((c) => `${c.label} ${c.cell(row).text}`)].join("\n")}>{row.name}</b>
        <small><Figure column={line.price} row={row} /></small>
      </td>
      {parts.includes("line") && <td className="rk-day-cell"><RankDayLine row={row} /></td>}
      {parts.includes("extra") && <td className="rk-extra">{extra && <Figure column={extra} row={row} />}</td>}
      {withQuote && (
        <td className="rk-quote">
          <Figure column={line.basis} row={row} />
          {line.support && <small><Figure column={line.support} row={row} /></small>}
        </td>
      )}
    </tr>
  );
}

const RankingTableRow = memo(RankingTableRowFrame);

export function RankingTable({ windowId = null, ranking, rows, activeRow, lined, onChoose, onShowFlow, onNearEnd, scroller }: Props) {
  const density = useDensity();
  const { winPadXPx } = densitySpec(density);
  const rowPadPx = winPadXPx - ROW_INSET_PX;
  const line = useMemo(() => rankingLine(ranking), [ranking]);
  const fit = useCallback((chosen: readonly RankingPart[], width: number) => fitRankingParts(chosen, width, winPadXPx), [winPadXPx]);
  const { shown: parts } = useFitted(scroller, lined ? LINED_PARTS : PARTS, fit);
  const withMark = parts.includes("mark");
  const withRank = parts.includes("rank");
  const withQuote = parts.includes("quote");
  const withLine = parts.includes("line");
  const extra = parts.includes("extra") ? extraColumn(line) : null;
  const table = useRef<HTMLTableElement>(null);
  useRowGlide(table, rows.map((row) => row.code));
  const menuFocusRef = useRef<HTMLElement | null>(null);
  const [menu, setMenu] = useState<RankingMenuState | null>(null);
  const menuRow = menu && rows.find((row) => row.code === menu.code);
  useEffect(() => { if (menu && !menuRow) setMenu(null); }, [menu, menuRow]);
  const openMenu = useCallback((code: SymbolCode, x: number, y: number) => {
    const rowElement = findRankingRowElement(table.current, code);
    rowElement?.focus({ preventScroll: true });
    menuFocusRef.current = rowElement ?? scroller.current;
    setMenu({ code, x, y });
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
          {withRank && <col style={{ width: rowPadPx + RANK_WIDTH }} />}
          {withMark && <col style={{ width: (withRank ? LIST_COLUMN_GAP : rowPadPx) + LIST_MARK_WIDTH }} />}
          <col style={withLine ? { width: NAME_WIDTH_BESIDE_LINE } : undefined} />
          {withLine && <col />}
          {parts.includes("extra") && <col style={{ width: LIST_COLUMN_GAP + RANKING_EXTRA_WIDTH }} />}
          {withQuote && <col style={{ width: LIST_COLUMN_GAP + RANKING_QUOTE_WIDTH + rowPadPx }} />}
        </colgroup>
        <thead className="sr-only">
          <tr>
            {withRank && <th scope="col">순위</th>}
            <th scope="col" colSpan={withMark ? 2 : 1}>{`종목 · ${line.price.label}`}</th>
            {withLine && <th scope="col">오늘의 선</th>}
            {parts.includes("extra") && <th scope="col">{extra?.label}</th>}
            {withQuote && <th scope="col">{[line.basis, line.support].flatMap((c) => c?.label ?? []).join(" · ")}</th>}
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
              lined={lined}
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
          onShowFlow={onShowFlow && (() => onShowFlow(menuRow.code))}
          onClose={() => setMenu((current) => current === menu ? null : current)}
        />
      )}
    </div>
  );
}
