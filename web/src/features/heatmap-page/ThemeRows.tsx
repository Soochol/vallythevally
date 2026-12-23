import { type DragEvent, memo, type RefObject, useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatKrwCompact, formatPercent, formatPrice } from "../../lib/format";
import { rateSide } from "../../lib/heat/colors";
import { quoteBook } from "../../stores/realtime";
import { GripIcon, MoreIcon } from "../../ui/icons";
import { useSendSymbol } from "../pages/sendSymbol";
import { putWatchSymbolAtPutTarget } from "../watch/watchlistEdits";
import { boardRows, sortRows, type SnapshotRow } from "./arrange";
import type { HeatmapSection } from "./HeatmapPage";
import { PhoneHeatmapRow } from "./PhoneHeatmapListParts";
import { filterThemeRows, normalizeSearchQuery } from "./search";
import type { SortMode } from "./settings";
import type { ThemeChoice } from "./themeQuickEdit";
import { TileMenu, type TileMenuState } from "./TileMenu";
import type { InlineEditActions } from "./useHeatmapInlineEdit";
import { rowNumbers } from "./widestNumbers";

export const MIN_STOCK_RATE_SCALE = 5;
const TRADED_SHARE_BAR_PX = 64;

export type RowVariant = "plain" | "table";

export type ListDrag =
  | { kind: "group"; themeId: string }
  | { kind: "stock"; fromThemeId: string; code: SymbolCode };

export interface VisibleTheme {
  section: HeatmapSection;
  rows: readonly SnapshotRow[];
}

export function useVisibleThemes(
  sections: readonly HeatmapSection[],
  names: ReadonlyMap<SymbolCode, string>,
  sort: SortMode,
  query: string,
): readonly VisibleTheme[] {
  const needle = normalizeSearchQuery(query);
  return useMemo(() => sections.flatMap((section) => {
    const all = sortRows(boardRows(section.theme, names), sort);
    if (!needle) return [{ section, rows: all }];
    const matched = filterThemeRows(section.title, all, needle);
    return matched.length > 0 || section.title.toLowerCase().includes(needle) ? [{ section, rows: matched }] : [];
  }), [sections, names, sort, needle]);
}

export function RateBar({ rate, scale }: { rate: number | null; scale: number }) {
  const share = rate === null ? 0 : Math.min(Math.abs(rate) / scale, 1);
  return (
    <span className="hm-rate-bar" data-side={rate === null ? "none" : rateSide(rate)} aria-hidden="true">
      <i style={{ width: `${share * 50}%` }} />
    </span>
  );
}

function TradedShare({ traded, themeTraded }: { traded: number | null; themeTraded: number }) {
  if (traded === null || themeTraded <= 0) return <span className="hm-traded-share" />;
  const share = Math.min(traded / themeTraded, 1);
  return (
    <span className="hm-traded-share">
      <i style={{ width: share * TRADED_SHARE_BAR_PX }} aria-hidden="true" />
      {Math.round(share * 100)}%
    </span>
  );
}

interface RowProps {
  themeId: string;
  row: SnapshotRow;
  variant?: RowVariant;
  themeTraded?: number;
  rateScale?: number;
  desktop?: boolean;
  showMore?: boolean;
  dndEnabled: boolean;
  customSort: boolean;
  dragRef: RefObject<ListDrag | null>;
  dropMark: "before" | "after" | undefined;
  onRowMark(code: SymbolCode, mark: "before" | "after" | null): void;
  onStockGroupDrop?(mode: "move" | "copy"): void;
  onClearMarks(): void;
  onSend(row: SnapshotRow): void;
  onMenu(code: SymbolCode, x: number, y: number): void;
  onReorderSymbol(code: SymbolCode, targetCode: SymbolCode, after: boolean): void;
  onTransferStock(fromId: string, code: SymbolCode, copy: boolean, targetCode: SymbolCode, after: boolean): void;
  onStockDragChange?(dragging: boolean): void;
}

const lowerHalf = (event: DragEvent<HTMLElement>) => {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientY > box.top + box.height / 2;
};

function useLiveRowQuote(row: SnapshotRow) {
  const { code } = row;
  const subscribe = useMemo(() => (listener: () => void) => quoteBook.subscribe(code, listener), [code]);
  const { quote } = useSyncExternalStore(subscribe, () => quoteBook.get(code));
  return { quote: quote ?? null, ...rowNumbers(row, quote) };
}

export const ListRow = memo(function ListRow({
  themeId,
  row,
  variant = "plain",
  themeTraded = 0,
  rateScale = MIN_STOCK_RATE_SCALE,
  desktop = true,
  showMore = !desktop,
  dndEnabled,
  customSort,
  dragRef,
  dropMark,
  onRowMark,
  onStockGroupDrop,
  onClearMarks,
  onSend,
  onMenu,
  onReorderSymbol,
  onTransferStock,
  onStockDragChange,
}: RowProps) {
  const { quote: liveQuote, price, rate, expected } = useLiveRowQuote(row);
  const [dragging, setDragging] = useState(false);
  const rateText = rate === null ? "–" : formatPercent(rate);
  const priceText = price === null ? "–" : formatPrice(price, false);
  const traded = row.tradedMillionWon === null ? "–" : formatKrwCompact(row.tradedMillionWon, "short");
  const side = rate === null ? "none" : rateSide(rate);

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    onMenu(row.code, event.clientX, event.clientY);
  };
  const handleDragStart = (event: DragEvent<HTMLDivElement>) => {
    if ((!desktop && !dndEnabled) || (event.target as Element).closest(".hm-list-row-more")) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "all";
    event.dataTransfer.setData("text/plain", row.code);
    dragRef.current = { kind: "stock", fromThemeId: themeId, code: row.code };
    setDragging(true);
    onStockDragChange?.(true);
  };
  const handleDragEnd = () => {
    setDragging(false);
    onStockDragChange?.(false);
    onClearMarks();
    dragRef.current = null;
  };
  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "stock") return;
    const sameGroup = drag.fromThemeId === themeId;
    if (sameGroup && (!dndEnabled || drag.code === row.code)) return;
    event.preventDefault();
    event.stopPropagation();
    const copy = !sameGroup && event.shiftKey;
    if (!sameGroup) onStockGroupDrop?.(copy ? "copy" : "move");
    if (sameGroup || customSort) {
      onRowMark(row.code, lowerHalf(event) ? "after" : "before");
    }
  };
  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      onRowMark(row.code, null);
    }
  };
  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "stock") return;
    event.preventDefault();
    event.stopPropagation();
    const after = lowerHalf(event);
    const copy = event.shiftKey;
    onClearMarks();
    onStockDragChange?.(false);
    dragRef.current = null;
    if (drag.fromThemeId === themeId) {
      if (dndEnabled && drag.code !== row.code) onReorderSymbol(drag.code, row.code, after);
    } else {
      onTransferStock(drag.fromThemeId, drag.code, copy, row.code, after);
    }
  };

  if (!desktop) {
    return (
      <PhoneHeatmapRow
        row={row}
        liveQuote={liveQuote}
        expected={expected}
        side={side}
        dragging={dragging}
        dndEnabled={dndEnabled}
        showMore={showMore}
        dropMark={dropMark}
        onContextMenu={handleContextMenu}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onSend={onSend}
        onMenu={onMenu}
      />
    );
  }
  const rateMarks = (
    <span className="hm-list-rate" data-side={side}>
      {rateText}
      {expected && <span aria-hidden="true">*</span>}
    </span>
  );
  const priceMarks = (
    <span className="hm-list-price">
      {priceText}
      {expected && <span aria-hidden="true">*</span>}
    </span>
  );

  return (
    <li className="hm-list-item" data-drop-row={dropMark}>
      <div
        role="button"
        tabIndex={0}
        draggable
        className="hm-list-row"
        data-variant={variant}
        data-code={row.code}
        data-side={side}
        data-dragging={dragging ? "" : undefined}
        aria-label={expected ? `${row.name} ${priceText} ${rateText} 예상체결` : `${row.name} ${priceText} ${rateText}`}
        aria-haspopup="menu"
        aria-keyshortcuts="Shift+F10"
        onClick={(event) => {
          if ((event.target as Element).closest(".hm-list-row-more")) return;
          onSend(row);
        }}
        onContextMenu={handleContextMenu}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onSend(row);
            return;
          }
          if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
          event.preventDefault();
          const box = event.currentTarget.getBoundingClientRect();
          onMenu(row.code, box.x, box.bottom);
        }}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <span className="hm-list-row-grip" aria-hidden="true">
          <GripIcon size={11} />
        </span>
        <span className="hm-list-name">{row.name}</span>
        {priceMarks}
        {rateMarks}
        {variant === "table" && <RateBar rate={rate} scale={rateScale} />}
        <span className="hm-list-traded">{traded}</span>
        {variant === "table" && <TradedShare traded={row.tradedMillionWon} themeTraded={themeTraded} />}
        {showMore && (
          <button
            type="button"
            className="hm-list-row-more"
            aria-label={`${row.name} 메뉴`}
            aria-haspopup="menu"
            onClick={(event) => {
              event.stopPropagation();
              const box = event.currentTarget.getBoundingClientRect();
              onMenu(row.code, box.right, box.bottom);
            }}
          >
            <MoreIcon size={16} />
          </button>
        )}
      </div>
    </li>
  );
});

interface ThemeRowsProps {
  section: HeatmapSection;
  rows: readonly SnapshotRow[];
  variant?: RowVariant;
  rateScale?: number;
  names: ReadonlyMap<SymbolCode, string>;
  themes: readonly ThemeChoice[];
  desktop: boolean;
  showRowMore: boolean;
  dndEnabled: boolean;
  customSort: boolean;
  dragRef: RefObject<ListDrag | null>;
  edit: InlineEditActions;
  onStockGroupDrop?(mode: "move" | "copy"): void;
  onClearGroupMarks?(): void;
  onStockDragChange(dragging: boolean): void;
}

export function ThemeRows({
  section,
  rows,
  variant,
  rateScale,
  names,
  themes,
  desktop,
  showRowMore,
  dndEnabled,
  customSort,
  dragRef,
  edit,
  onStockGroupDrop,
  onClearGroupMarks,
  onStockDragChange,
}: ThemeRowsProps) {
  const send = useSendSymbol();
  const root = useRef<HTMLUListElement>(null);
  const [menu, setMenu] = useState<TileMenuState | null>(null);
  const [rowMark, setRowMark] = useState<{ code: SymbolCode; mark: "before" | "after" } | null>(null);

  const handleRowMark = useCallback((code: SymbolCode, mark: "before" | "after" | null) => {
    setRowMark((current) => {
      if (mark === null) return current?.code === code ? null : current;
      if (current?.code === code && current.mark === mark) return current;
      return { code, mark };
    });
  }, []);
  const clearMarks = useCallback(() => {
    setRowMark(null);
    onClearGroupMarks?.();
  }, [onClearGroupMarks]);
  const openMenu = useCallback((code: SymbolCode, x: number, y: number) => {
    const target =
      root.current?.querySelector<HTMLElement>(`.hm-list-row[data-code="${code}"]`) ??
      root.current?.querySelector<HTMLElement>(`.hm-list-phone-row[data-code="${code}"] .phone-stock-row`);
    target?.focus();
    setMenu({ code, kind: "actions", x, y });
  }, []);
  const sendRow = useCallback((row: SnapshotRow) => send({ code: row.code, name: row.name }), [send]);
  const reorderRow = useCallback((code: SymbolCode, targetCode: SymbolCode, after: boolean) => edit.reorderSymbol(section.key, code, targetCode, after), [edit, section.key]);
  const transferRow = useCallback((fromId: string, code: SymbolCode, copy: boolean, targetCode: SymbolCode, after: boolean) => {
    edit.transferStock(fromId, section.key, code, { copy, targetCode, after });
  }, [edit, section.key]);
  const current = useMemo((): ThemeChoice => ({ id: section.key, name: section.title, symbols: section.symbols }), [section.key, section.title, section.symbols]);

  return (
    <>
      <ul ref={root} className="hm-list-rows" aria-label={`${section.title} 담은 종목`}>
        {rows.map((row) => (
          <ListRow
            key={row.code}
            themeId={section.key}
            row={row}
            variant={variant}
            themeTraded={section.theme.summary?.tradedMillionWon}
            rateScale={rateScale}
            desktop={desktop}
            showMore={showRowMore}
            dndEnabled={dndEnabled}
            customSort={customSort}
            dragRef={dragRef}
            dropMark={rowMark?.code === row.code ? rowMark.mark : undefined}
            onRowMark={handleRowMark}
            onStockGroupDrop={onStockGroupDrop}
            onClearMarks={clearMarks}
            onSend={sendRow}
            onMenu={openMenu}
            onReorderSymbol={reorderRow}
            onTransferStock={transferRow}
            onStockDragChange={onStockDragChange}
          />
        ))}
      </ul>
      {menu && (
        <TileMenu
          name={names.get(menu.code) ?? menu.code}
          code={menu.code}
          current={current}
          themes={themes}
          menu={menu}
          root={root}
          onSend={() => send({ code: menu.code, name: names.get(menu.code) ?? menu.code })}
          onAddToWatchlist={() => putWatchSymbolAtPutTarget({ code: menu.code, name: names.get(menu.code) ?? menu.code })}
          onShowThemes={() => setMenu({ ...menu, kind: "themes" })}
          onBack={() => setMenu({ ...menu, kind: "actions" })}
          onAdd={(target) => edit.addSymbol(target.id, menu.code, names.get(menu.code) ?? menu.code)}
          onRemove={() => edit.removeSymbol(section.key, menu.code, names.get(menu.code) ?? menu.code)}
          onClose={() => setMenu((open) => (open === menu ? null : open))}
        />
      )}
    </>
  );
}
