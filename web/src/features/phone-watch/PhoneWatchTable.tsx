import { type ComponentType, memo, type ReactNode, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchGroup } from "../../api/generated/WatchGroup";
import type { Watchlist } from "../../api/generated/Watchlist";
import { ApiRequestError } from "../../api/http";
import { useSymbolInfo } from "../../api/queries";
import { direction, formatMillionWonCompact, formatSignedMillionWonCompact, formatVolume } from "../../lib/format";
import { ariaShortcutsOf, matchWatchRowHotkey } from "../../lib/hotkeys";
import { rowKey, type RowStep, type WatchRowRef } from "../../lib/watchlist";
import { tradedQuoteOf } from "../../stores/quoteBook";
import { quoteBook } from "../../stores/realtime";
import { currentActionKeys, useActionKeys } from "../../stores/ui";
import { useWatchMicro } from "../../stores/watchMicro";
import { useWatchQuote } from "../../stores/watchQuote";
import { GripIcon, MoreIcon } from "../../ui/icons";
import { SymbolName } from "../list/listRow";
import type { PhoneStockContext } from "../phone-shell";
import {
  MissingValue,
  PHONE_COLUMN_WIDTH,
  PhoneTable,
  type PhoneTableColumn,
  type PhoneTableSort,
  StockPriceCell,
  StockRateCell,
  TableValue,
} from "../phone-ui";
import { ViOnsetMark } from "../ui/ViOnsetMark";
import { useOpeningQuote } from "../watch/useOpeningQuote";
import { removeWatchRow } from "../watch/watchlistEdits";
import { WatchViBadge } from "../watch/WatchViBadge";
import type { PhoneWatchSortKey, PhoneWatchSortState } from "./model";
import { WatchReasonTag } from "./WatchReasonTag";

export type PhoneWatchItem =
  | { readonly kind: "memo"; readonly group: WatchGroup }
  | { readonly kind: "symbol"; readonly code: SymbolCode; readonly groupId: string; readonly index: number };

type SymbolItem = Extract<PhoneWatchItem, { kind: "symbol" }>;

type ColumnKey = Exclude<PhoneWatchSortKey, "manual"> | "actions";

const ROW_ACTION_IDS = ["watchMoveUp", "watchMoveDown", "watchRemove"] as const;
const VOLUME_WIDTH = 88;
const ACTIONS_WIDTH = 104;

export const PHONE_WATCH_NAME_MIN_WIDTH = 128;
export const PHONE_WATCH_NAME_WIDTH = 144;

export function phoneWatchNameWidth(boxWidth: number): number {
  if (boxWidth <= 0) return PHONE_WATCH_NAME_WIDTH;
  const rest = PHONE_COLUMN_WIDTH.price + PHONE_COLUMN_WIDTH.rate + PHONE_COLUMN_WIDTH.amount;
  return Math.max(PHONE_WATCH_NAME_MIN_WIDTH, boxWidth - rest);
}

interface RowHandlers {
  readonly onOpenStock: (
    symbol: string,
    options?: { readonly section?: string; readonly context?: PhoneStockContext },
  ) => void;
  readonly onMoveRow: (row: WatchRowRef, step: RowStep) => void;
  readonly onOpenMenu: (row: WatchRowRef, name: string, x: number, y: number, trigger: HTMLElement | null) => void;
  readonly onPointerDragStart: (pointerId: number, clientY: number, row: WatchRowRef, name: string) => void;
}

interface CellProps extends RowHandlers {
  readonly item: SymbolItem;
  readonly idBase: string;
  readonly list: Watchlist;
  readonly listSymbols: readonly SymbolCode[];
  readonly activeSymbol: string;
  readonly editing: boolean;
  readonly menuOpen: boolean;
}

const cellIds = (idBase: string, index: number) => ({
  name: `${idBase}-${index}-name`,
  kvi: `${idBase}-${index}-kvi`,
  nvi: `${idBase}-${index}-nvi`,
  price: `${idBase}-${index}-price`,
  rate: `${idBase}-${index}-rate`,
  unknown: `${idBase}-${index}-unknown`,
});

function useRowSymbol(code: SymbolCode) {
  const info = useSymbolInfo(code);
  return {
    name: info.data?.name ?? code,
    unknown: info.error instanceof ApiRequestError && info.error.code === "unknown_symbol",
  };
}

function useRowQuote(code: SymbolCode) {
  return useOpeningQuote(code, useWatchQuote(code).quote);
}

const NameCell = memo(function NameCell({
  item,
  idBase,
  list,
  listSymbols,
  activeSymbol,
  editing,
  menuOpen,
  onOpenStock,
  onMoveRow,
  onOpenMenu,
}: CellProps) {
  const actionKeys = useActionKeys();
  const { code, groupId } = item;
  const row: WatchRowRef = { code, groupId };
  const { name, unknown } = useRowSymbol(code);
  const ids = cellIds(idBase, item.index);
  const remove = () => removeWatchRow(list, row, name);
  const openStock = () => {
    const traded = tradedQuoteOf(quoteBook.get(code));
    onOpenStock(code, {
      context: { listSymbols, previewName: name, previewPrice: traded?.price, previewChangeRate: traded?.changeRate },
    });
  };
  const focusNeighbor = (current: HTMLButtonElement, step: -1 | 1) => {
    const all = Array.from(current.closest("section")?.querySelectorAll<HTMLElement>("[data-main]") ?? []);
    all[all.indexOf(current) + step]?.focus();
  };

  return (
    <span className="phone-watch-name">
      <ViOnsetMark code={code} />
      {editing && (
        <button type="button" data-watch-edit-remove="" className="phone-watch-edit-remove" aria-label={`${name} 빼기`} onClick={remove}>
          <CircleMinusIcon />
        </button>
      )}
      <button
        type="button"
        data-main=""
        data-name={name}
        data-editing={editing ? "true" : "false"}
        className="phone-table-row-btn phone-watch-main"
        aria-current={activeSymbol === code ? "true" : undefined}
        aria-labelledby={
          editing
            ? `${ids.name} ${ids.kvi} ${ids.nvi}`
            : unknown
              ? `${ids.name} ${ids.unknown}`
              : `${ids.name} ${ids.kvi} ${ids.nvi} ${ids.price} ${ids.rate}`
        }
        aria-keyshortcuts={`${ariaShortcutsOf(actionKeys, ROW_ACTION_IDS)} Shift+F10`.trim()}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={() => {
          if (!editing) openStock();
        }}
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            onOpenMenu(row, name, box.x, box.bottom, event.currentTarget);
            return;
          }
          const act = matchWatchRowHotkey(event, currentActionKeys());
          if (act === "remove") {
            event.preventDefault();
            remove();
            return;
          }
          if (act === "moveUp" || act === "moveDown") {
            event.preventDefault();
            onMoveRow(row, act === "moveUp" ? -1 : 1);
            return;
          }
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          focusNeighbor(event.currentTarget, event.key === "ArrowUp" ? -1 : 1);
        }}
      >
        <span id={ids.name} className="phone-watch-name-text" data-symbol-name="">
          <SymbolName name={name} />
        </span>
        <WatchViBadge id={ids.kvi} code={code} market="krx" />
        <WatchViBadge id={ids.nvi} code={code} market="nxt" />
        <WatchReasonTag code={code} enabled={!editing && !unknown} />
      </button>
    </span>
  );
});

function CircleMinusIcon() {
  return (
    <svg viewBox="0 0 20 20" width={20} height={20} aria-hidden="true" className="flex-none">
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M6.5 10h7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function ActionsCell({ item, menuOpen, onOpenMenu, onMoveRow, onPointerDragStart }: CellProps) {
  const row: WatchRowRef = { code: item.code, groupId: item.groupId };
  const { name } = useRowSymbol(item.code);
  return (
    <span className="phone-watch-edit-actions">
      <button
        type="button"
        className="phone-watch-edit-btn"
        aria-label={`${name} 행 동작`}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          onOpenMenu(row, name, box.right, box.bottom, event.currentTarget);
        }}
      >
        <MoreIcon />
      </button>
      <button
        type="button"
        data-watch-drag-handle=""
        className="phone-watch-drag-handle"
        aria-label={`${name} 순서 끌기`}
        aria-keyshortcuts="ArrowUp ArrowDown"
        onPointerDown={(event) => {
          if (event.button > 0) return;
          event.preventDefault();
          onPointerDragStart(event.pointerId, event.clientY, row, name);
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          onMoveRow(row, event.key === "ArrowUp" ? -1 : 1);
        }}
      >
        <GripIcon size={18} />
      </button>
    </span>
  );
}

function PriceCell({ item, idBase }: CellProps) {
  const { unknown } = useRowSymbol(item.code);
  const { priced, awaitsPrice } = useRowQuote(item.code);
  const ids = cellIds(idBase, item.index);
  if (unknown) {
    return (
      <span id={ids.unknown} className="phone-watch-unknown">
        찾을 수 없음
      </span>
    );
  }
  if (awaitsPrice) return null;
  return (
    <span id={ids.price}>
      <StockPriceCell code={item.code} quote={priced} />
    </span>
  );
}

function RateCell({ item, idBase }: CellProps) {
  const { unknown } = useRowSymbol(item.code);
  const { priced, awaitsPrice } = useRowQuote(item.code);
  if (unknown || awaitsPrice) return null;
  return (
    <span id={cellIds(idBase, item.index).rate}>
      <StockRateCell quote={priced} />
    </span>
  );
}

function TradedCell({ item }: CellProps) {
  const { priced, awaitsTrade } = useRowQuote(item.code);
  if (awaitsTrade) return null;
  const traded = priced?.tradedMillionWon;
  return <TableValue text={traded === undefined || !Number.isFinite(traded) ? null : formatMillionWonCompact(traded)} />;
}

function VolumeCell({ item }: CellProps) {
  const { priced, awaitsTrade } = useRowQuote(item.code);
  if (awaitsTrade) return null;
  return <TableValue text={priced === undefined || !Number.isFinite(priced.volume) ? null : formatVolume(priced.volume)} />;
}

function NetCell({ item, field }: CellProps & { readonly field: "whaleNetMillionWon" | "programNetMillionWon" }) {
  const { awaitsTrade } = useRowQuote(item.code);
  const value = useWatchMicro(item.code, true)[field];
  if (awaitsTrade) return null;
  if (value === undefined || !Number.isFinite(value)) return <MissingValue />;
  return <TableValue text={formatSignedMillionWonCompact(value)} direction={direction(value)} />;
}

function WhaleCell(props: CellProps) {
  return <NetCell {...props} field="whaleNetMillionWon" />;
}

function ProgramCell(props: CellProps) {
  return <NetCell {...props} field="programNetMillionWon" />;
}

export interface PhoneWatchTableProps extends RowHandlers {
  readonly items: readonly PhoneWatchItem[];
  readonly idBase: string;
  readonly list: Watchlist;
  readonly listSymbols: readonly SymbolCode[];
  readonly activeSymbol: string;
  readonly editing: boolean;
  readonly menuRowKey: string | null;
  readonly dropBeforeKey: string | null;
  readonly draggedKey: string | null;
  readonly nameWidth: number;
  readonly sort: PhoneWatchSortState;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly onSortChange: (next: PhoneWatchSortState) => void;
  readonly renderMemo: (group: WatchGroup) => ReactNode;
}

export function PhoneWatchTable({
  items,
  idBase,
  list,
  listSymbols,
  activeSymbol,
  editing,
  menuRowKey,
  dropBeforeKey,
  draggedKey,
  nameWidth,
  sort,
  paddingTop,
  paddingBottom,
  onSortChange,
  renderMemo,
  onOpenStock,
  onMoveRow,
  onOpenMenu,
  onPointerDragStart,
}: PhoneWatchTableProps) {
  const columns = useMemo<readonly [PhoneTableColumn<PhoneWatchItem, ColumnKey>, ...PhoneTableColumn<PhoneWatchItem, ColumnKey>[]]>(() => {
    const cell = (Cell: ComponentType<CellProps>) => (item: PhoneWatchItem) =>
      item.kind === "symbol" ? (
        <Cell
          item={item}
          idBase={idBase}
          list={list}
          listSymbols={listSymbols}
          activeSymbol={activeSymbol}
          editing={editing}
          menuOpen={menuRowKey === rowKey(item)}
          onOpenStock={onOpenStock}
          onMoveRow={onMoveRow}
          onOpenMenu={onOpenMenu}
          onPointerDragStart={onPointerDragStart}
        />
      ) : null;
    const nameCell = cell(NameCell);
    const name: PhoneTableColumn<PhoneWatchItem, ColumnKey> = {
      key: "name",
      label: "종목",
      align: "left",
      sortable: !editing,
      defaultSort: "asc",
      width: editing ? undefined : nameWidth,
      render: (item) => (item.kind === "memo" ? renderMemo(item.group) : nameCell(item)),
    };
    if (editing) return [name, { key: "actions", label: "편집", width: ACTIONS_WIDTH, render: cell(ActionsCell) }];
    const value = (key: ColumnKey, label: string, width: number, Cell: ComponentType<CellProps>): PhoneTableColumn<PhoneWatchItem, ColumnKey> => ({
      key,
      label,
      width,
      numeric: true,
      sortable: true,
      render: cell(Cell),
    });
    return [
      name,
      value("price", "현재가", PHONE_COLUMN_WIDTH.price, PriceCell),
      value("changeRate", "등락률", PHONE_COLUMN_WIDTH.rate, RateCell),
      value("tradedValue", "거래대금", PHONE_COLUMN_WIDTH.amount, TradedCell),
      value("whale", "고래", PHONE_COLUMN_WIDTH.amount, WhaleCell),
      value("program", "프로그램", PHONE_COLUMN_WIDTH.amount, ProgramCell),
      value("volume", "거래량", VOLUME_WIDTH, VolumeCell),
    ];
  }, [idBase, list, listSymbols, activeSymbol, editing, menuRowKey, nameWidth, renderMemo, onOpenStock, onMoveRow, onOpenMenu, onPointerDragStart]);

  const tableSort: PhoneTableSort<ColumnKey> | null = sort.key === "manual" ? null : { key: sort.key, direction: sort.direction };

  return (
    <PhoneTable
      columns={columns}
      rows={items}
      getRowKey={(item) => (item.kind === "memo" ? `memo:${item.group.id}` : rowKey(item))}
      rowKind={(item) => (item.kind === "memo" ? "group" : undefined)}
      rowData={(item) =>
        item.kind === "memo"
          ? {}
          : {
              "data-code": item.code,
              "data-group-id": item.groupId,
              ...(dropBeforeKey === rowKey(item) ? { "data-drop-before": "true" } : {}),
              ...(draggedKey === rowKey(item) ? { "data-dragging": "true" } : {}),
            }
      }
      density="compact"
      sort={tableSort}
      onSortChange={(next) => {
        if (next.key !== "actions") onSortChange({ key: next.key, direction: next.direction });
      }}
      ariaLabel="관심종목 시세 표"
      topSpacer={paddingTop}
      bottomSpacer={paddingBottom}
    />
  );
}
