import type { DragEvent, RefObject } from "react";
import type { HeatmapThemeSummary } from "../../api/generated/HeatmapThemeSummary";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { shownPriceOf } from "../../lib/expectedQuote";
import { formatPrice } from "../../lib/format";
import { MoreIcon, PlusIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { MissingValue, PercentValue } from "../phone-ui/StockCells";
import { ExpectedMark } from "../phone-ui/PhoneStockRow";
import type { SnapshotRow } from "./arrange";

const wholeEok = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const smallEok = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 1 });

export function formatTradedEok(millionWon: number): string {
  const eok = millionWon / 100;
  return (Math.abs(eok) < 10 ? smallEok : wholeEok).format(eok);
}

function TradedValue({ millionWon }: { readonly millionWon: number | null }) {
  if (millionWon === null) return <MissingValue />;
  return (
    <>
      {formatTradedEok(millionWon)}
      <span className="phone-hm-unit">억</span>
    </>
  );
}

export interface PhoneHeatmapRowProps {
  readonly row: SnapshotRow;
  readonly liveQuote: Quote | null;
  readonly side: "up" | "down" | "flat" | "none";
  readonly dragging: boolean;
  readonly dndEnabled: boolean;
  readonly showMore: boolean;
  readonly dropMark: "before" | "after" | undefined;
  readonly onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void;
  readonly onDragStart: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragEnd: () => void;
  readonly onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLDivElement>) => void;
  readonly onSend: (row: SnapshotRow) => void;
  readonly onMenu: (code: SymbolCode, x: number, y: number) => void;
}

export function PhoneHeatmapRow({
  row,
  liveQuote,
  side,
  dragging,
  dndEnabled,
  showMore,
  dropMark,
  onContextMenu,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDragLeave,
  onDrop,
  onSend,
  onMenu,
}: PhoneHeatmapRowProps) {
  const { price, changeRate, expected } = shownPriceOf(liveQuote, row);
  return (
    <li className="hm-list-item" data-drop-row={dropMark}>
      <div
        className="hm-list-phone-row"
        data-code={row.code}
        data-side={side}
        data-dragging={dragging ? "" : undefined}
        data-more={showMore ? "" : undefined}
        draggable={dndEnabled}
        onContextMenu={onContextMenu}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <button type="button" className="hm-list-phone-stock" onClick={() => onSend(row)}>
          <span className="hm-list-phone-name" data-symbol-name="">{row.name}</span>
          <span className="hm-list-phone-price num" data-stock-price="">
            {price === null ? <MissingValue /> : formatPrice(price, false)}
            {expected && <ExpectedMark />}
          </span>
          <span className="hm-list-phone-rate num">
            <PercentValue value={changeRate} />
            {expected && <ExpectedMark />}
          </span>
          <span className="hm-list-phone-traded num">
            <TradedValue millionWon={liveQuote?.tradedMillionWon ?? row.tradedMillionWon} />
          </span>
        </button>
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
}

export interface PhoneHeatmapThemeRowProps {
  readonly sectionKey: string;
  readonly title: string;
  readonly summary: HeatmapThemeSummary | null;
  readonly rowCount: number;
  readonly expanded: boolean;
  readonly renaming: boolean;
  readonly renameSlot: React.ReactNode;
  readonly onToggle: (themeId: string) => void;
}

export function PhoneHeatmapThemeRow({
  sectionKey,
  title,
  summary,
  rowCount,
  expanded,
  renaming,
  renameSlot,
  onToggle,
}: PhoneHeatmapThemeRowProps) {
  if (renaming) return <div className="hm-phone-group-bar">{renameSlot}</div>;
  const total = summary === null ? rowCount : summary.rising + summary.falling + summary.flat;
  return (
    <div className="hm-phone-group-bar">
      <button type="button" className="hm-phone-group-toggle" aria-expanded={expanded} onClick={() => onToggle(sectionKey)}>
        <h2 className="hm-phone-group-title">{title}</h2>
        <span className="hm-phone-group-rate num">
          <PercentValue value={summary?.weightedRate} />
        </span>
        <span className="hm-phone-group-rising num">
          {summary === null ? <MissingValue /> : summary.rising}
          <span className="hm-phone-group-total"> / {total}</span>
        </span>
        <span className="hm-phone-group-traded num">
          {summary === null ? <MissingValue /> : formatTradedEok(summary.tradedMillionWon)}
        </span>
      </button>
    </div>
  );
}

export interface PhoneHeatmapThemeActionsProps {
  readonly sectionKey: string;
  readonly title: string;
  readonly deleting: boolean;
  readonly groupMenuBtn: RefObject<HTMLButtonElement | null>;
  readonly groupMenuOpen: boolean;
  readonly groupMenuItems: readonly MenuItem[];
  readonly onAdd: () => void;
  readonly onConfirmDelete: (themeId: string) => void;
  readonly onCancelDelete: () => void;
  readonly onToggleGroupMenu: () => void;
  readonly onCloseGroupMenu: () => void;
}

export function PhoneHeatmapThemeActions({
  sectionKey,
  title,
  deleting,
  groupMenuBtn,
  groupMenuOpen,
  groupMenuItems,
  onAdd,
  onConfirmDelete,
  onCancelDelete,
  onToggleGroupMenu,
  onCloseGroupMenu,
}: PhoneHeatmapThemeActionsProps) {
  if (deleting) {
    return (
      <div className="hm-phone-group-actions">
        <span className="hm-list-del-confirm">
          <button type="button" className="hm-list-mini" data-danger="" aria-label={`${title} 지우기 확인`} onClick={() => onConfirmDelete(sectionKey)}>
            지우기
          </button>
          <button type="button" className="hm-list-mini" aria-label={`${title} 지우기 취소`} onClick={onCancelDelete}>
            취소
          </button>
        </span>
      </div>
    );
  }
  return (
    <div className="hm-phone-group-actions">
      <button type="button" className="hm-phone-group-add" onClick={onAdd}>
        <PlusIcon size={14} />
        종목 추가
      </button>
      <button
        ref={groupMenuBtn}
        type="button"
        className="hm-list-head-more"
        data-zoom-trigger={sectionKey}
        aria-label={`${title} 메뉴`}
        aria-haspopup="menu"
        aria-expanded={groupMenuOpen}
        onClick={(event) => {
          event.stopPropagation();
          onToggleGroupMenu();
        }}
      >
        <MoreIcon size={16} />
      </button>
      {groupMenuOpen && <Menu label={`${title} 메뉴`} root={groupMenuBtn} items={groupMenuItems} onClose={onCloseGroupMenu} />}
    </div>
  );
}
