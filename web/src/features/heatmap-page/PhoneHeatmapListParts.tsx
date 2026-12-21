import type { DragEvent, RefObject } from "react";
import type { HeatmapThemeSummary } from "../../api/generated/HeatmapThemeSummary";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatKrwCompact } from "../../lib/format";
import { MoreIcon } from "../../ui/icons";
import { Menu, type MenuItem } from "../menu/Menu";
import { PhoneStockRow } from "../phone-ui/PhoneStockRow";
import type { SnapshotRow } from "./arrange";

export function formatPhoneGroupSummary(summary: HeatmapThemeSummary | null, rowCount: number): string {
  if (!summary) return `${rowCount}종목`;
  const parts: string[] = [];
  if (summary.tradedMillionWon > 0) {
    parts.push(formatKrwCompact(summary.tradedMillionWon, "full"));
  }
  const breadth: string[] = [];
  if (summary.rising > 0) breadth.push(`상승 ${summary.rising}`);
  if (summary.falling > 0) breadth.push(`하락 ${summary.falling}`);
  if (breadth.length === 0 && summary.flat > 0) breadth.push(`보합 ${summary.flat}`);
  if (breadth.length > 0) parts.push(breadth.join(" "));
  return parts.length > 0 ? parts.join(" · ") : `${rowCount}종목`;
}

export interface PhoneHeatmapRowProps {
  readonly row: SnapshotRow;
  readonly liveQuote: Quote | null;
  readonly expected: boolean;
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
  expected,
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
  return (
    <li className="hm-list-item" data-drop-row={dropMark}>
      <div
        className="hm-list-phone-row"
        data-code={row.code}
        data-side={side}
        data-dragging={dragging ? "" : undefined}
        draggable={dndEnabled}
        onContextMenu={onContextMenu}
        onDragStart={onDragStart}
        onDragEnd={onDragEnd}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <PhoneStockRow
          code={row.code}
          name={row.name}
          quote={liveQuote}
          price={liveQuote?.price ?? row.price}
          changeRate={liveQuote?.changeRate ?? row.changeRate}
          tradedMillionWon={liveQuote?.tradedMillionWon ?? row.tradedMillionWon}
          expected={expected}
          className="hm-list-phone-stock"
          onClick={() => onSend(row)}
        />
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

export interface PhoneHeatmapGroupBarProps {
  readonly sectionKey: string;
  readonly title: string;
  readonly summary: HeatmapThemeSummary | null;
  readonly rowCount: number;
  readonly weightedSide: "up" | "down" | "flat" | "none";
  readonly weightedText: string;
  readonly collapsed: boolean;
  readonly adding: boolean;
  readonly deleting: boolean;
  readonly renaming: boolean;
  readonly renameSlot: React.ReactNode;
  readonly groupMenuBtn: RefObject<HTMLButtonElement | null>;
  readonly groupMenuOpen: boolean;
  readonly groupMenuItems: readonly MenuItem[];
  readonly onToggle: (themeId: string) => void;
  readonly onConfirmDelete: (themeId: string) => void;
  readonly onCancelDelete: () => void;
  readonly onToggleGroupMenu: () => void;
  readonly onCloseGroupMenu: () => void;
}

export function PhoneHeatmapGroupBar({
  sectionKey,
  title,
  summary,
  rowCount,
  weightedSide,
  weightedText,
  collapsed,
  adding,
  deleting,
  renaming,
  renameSlot,
  groupMenuBtn,
  groupMenuOpen,
  groupMenuItems,
  onToggle,
  onConfirmDelete,
  onCancelDelete,
  onToggleGroupMenu,
  onCloseGroupMenu,
}: PhoneHeatmapGroupBarProps) {
  return (
    <div
      className="hm-phone-group-bar"
      data-side={weightedSide}
      data-adding={adding ? "" : undefined}
      data-deleting={deleting ? "" : undefined}
    >
      {renaming ? (
        renameSlot
      ) : (
        <button
          type="button"
          className="hm-phone-group-toggle"
          aria-expanded={!collapsed}
          onClick={() => onToggle(sectionKey)}
        >
          <h2 className="hm-phone-group-title">{title}</h2>
          <span className="hm-phone-group-summary">{formatPhoneGroupSummary(summary, rowCount)}</span>
        </button>
      )}

      {!renaming && (
        <span className="hm-list-avg" data-side={weightedSide} aria-label={`거래대금 가중 평균 ${weightedText}`}>
          {weightedText}
        </span>
      )}

      {deleting ? (
        <span className="hm-list-del-confirm">
          <button
            type="button"
            className="hm-list-mini"
            data-danger=""
            aria-label={`${title} 지우기 확인`}
            onClick={() => onConfirmDelete(sectionKey)}
          >
            지우기
          </button>
          <button
            type="button"
            className="hm-list-mini"
            aria-label={`${title} 지우기 취소`}
            onClick={onCancelDelete}
          >
            취소
          </button>
        </span>
      ) : (
        <>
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
          {groupMenuOpen && (
            <Menu
              label={`${title} 메뉴`}
              root={groupMenuBtn}
              items={groupMenuItems}
              onClose={onCloseGroupMenu}
            />
          )}
        </>
      )}
    </div>
  );
}
