import { type CSSProperties, type DragEvent, type KeyboardEvent, memo, type RefObject, useMemo, useRef, useState } from "react";
import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { copyKeyHeld } from "../../lib/copyKey";
import { shownPriceOf } from "../../lib/expectedQuote";
import { formatPercent } from "../../lib/format";
import { rateFill, rateSide, rateStrength } from "../../lib/heat/colors";
import { rateSlotOf } from "../../lib/heat/tileFit";
import { boardRows, type SnapshotRow } from "./arrange";
import { EmptyThemeList } from "./EmptyThemeList";
import type { HeatmapSection } from "./HeatmapPage";
import { ARROW_TO_DIRECTION, nearestInDirection } from "./mapNav";
import { filterThemeRows, normalizeSearchQuery } from "./search";
import type { HeatmapSettings } from "./settings";
import { boardMinHeight, fitCellText, fittingMovers, layoutThemeBoard, moversOf, reasonLinesOf, stripOf } from "./themeBoard";
import type { ListDrag } from "./ThemeRows";
import type { TileRect } from "./treemap";
import { useElementSize } from "./useElementSize";
import type { InlineEditActions } from "./useHeatmapInlineEdit";
import { useLiveQuote } from "./useLiveQuote";
import { useTileTextWidth } from "./useTileTextWidth";
import { stillLabel } from "./rateMarks";
import "./themeBoard.css";

const STRIP_LEAST_INK = 32;
const STRIP_MORE_INK = 53;

interface ThemeBoardProps {
  sections: readonly HeatmapSection[];
  settings: HeatmapSettings;
  names: ReadonlyMap<SymbolCode, string>;
  query: string;
  sectors: ReadonlyMap<string, LeadingSector>;
  selectedId: string | null;
  dragRef: RefObject<ListDrag | null>;
  edit: InlineEditActions;
  onSelect(themeId: string): void;
  onStockDragChange(dragging: boolean): void;
}

type DropMode = "move" | "copy";

const boxOf = ({ x, y, w, h }: TileRect): CSSProperties => ({ left: x, top: y, width: w, height: h });
const rateOf = (section: HeatmapSection) => section.theme.summary?.weightedRate ?? null;
const rateText = (rate: number | null) => (rate === null ? "–" : formatPercent(rate));
const sideOf = (rate: number | null) => (rate === null ? "none" : rateSide(rate));

function Mover({ row }: { row: SnapshotRow }) {
  const { changeRate, expected } = shownPriceOf(useLiveQuote(row.code), row);
  return (
    <span className="hm-cell-mover">
      <span>{row.name}</span>
      <span>{rateText(changeRate)}{expected && "*"}</span>
    </span>
  );
}

function pieceColor(rate: number, themeRate: number | null, range: HeatmapSettings["range"]): string {
  const side = rateSide(rate);
  const themeSide = themeRate !== null && themeRate < 0 ? "down" : "up";
  if (side !== "flat" && side !== themeSide) return `var(--${side})`;
  return `color-mix(in srgb, currentColor ${Math.round(STRIP_LEAST_INK + rateStrength(rate, range) * STRIP_MORE_INK)}%, transparent)`;
}

interface ThemeCellProps {
  section: HeatmapSection;
  rows: readonly SnapshotRow[];
  rect: TileRect;
  range: HeatmapSettings["range"];
  needle: string;
  reason: string | undefined;
  selected: boolean;
  dropMode: DropMode | undefined;
  onSelect(themeId: string): void;
}

const ThemeCell = memo(function ThemeCell({ section, rows, rect, range, needle, reason, selected, dropMode, onSelect }: ThemeCellProps) {
  const rate = rateOf(section);
  const text = rateText(rate);
  const slot = rateSlotOf(text);
  const widthOf = useTileTextWidth();
  const found = useMemo(() => (needle ? filterThemeRows(section.title, rows, needle) : null), [needle, section.title, rows]);
  const foundStocks = found !== null && found.length > 0 && found.length < rows.length;
  const fitted = useMemo(() => fitCellText(section.title, slot, rect.w, rect.h, widthOf), [section.title, slot, rect.w, rect.h, widthOf]);
  const reasonLines = useMemo(() => (reason === undefined || foundStocks ? 0 : reasonLinesOf(reason, fitted, widthOf)), [reason, foundStocks, fitted, widthOf]);
  const movers = useMemo(
    () => fittingMovers(foundStocks ? found : moversOf(rows, rate), { ...fitted, moverRoom: fitted.moverRoom - reasonLines }, slot, widthOf),
    [foundStocks, found, rows, rate, fitted, reasonLines, slot, widthOf],
  );
  const strip = useMemo(() => stripOf(rows), [rows]);
  return (
    <div
      className="hm-atlas-cell hm-theme-cell"
      data-atlas-theme={section.key}
      data-side={sideOf(rate)}
      data-selected={selected ? "" : undefined}
      data-drop-stock={dropMode}
      data-dim={found !== null && found.length === 0 && !section.title.toLowerCase().includes(needle) ? "true" : undefined}
      style={{ ...boxOf(rect), backgroundColor: rate === null ? "var(--raised)" : rateFill(rate, range) }}
    >
      <button type="button" className="hm-cell-open" data-zoom-trigger={section.key} aria-label={`${section.title}, ${text}`} aria-pressed={selected} style={{ padding: fitted.pad }} onClick={() => onSelect(section.key)}>
        <b className="hm-cell-name" style={{ fontSize: `${fitted.nameSize}px` }}>{fitted.nameLines.map((line, index) => <span key={index}>{line}</span>)}</b>
        <span className="hm-cell-rate" style={{ fontSize: `${fitted.rateSize}px` }}>{text}</span>
        {reasonLines > 0 && <span className="hm-cell-reason">{reason}</span>}
        {movers.length > 0 && <span className="hm-cell-movers" style={{ width: fitted.moverWidth }}>{movers.map((row) => <Mover key={row.code} row={row} />)}</span>}
        <span className="hm-cell-strip">{strip.map((piece) => <i key={piece.code} style={{ flexGrow: piece.share, backgroundColor: pieceColor(piece.rate, rate, range) }} />)}</span>
      </button>
    </div>
  );
});

interface FilledBoardProps extends ThemeBoardProps {
  rowsById: ReadonlyMap<string, readonly SnapshotRow[]>;
}

function FilledBoard({ sections, rowsById, settings, query, sectors, selectedId, dragRef, edit, onSelect, onStockDragChange }: FilledBoardProps) {
  const board = useRef<HTMLDivElement>(null);
  const [drop, setDrop] = useState<{ themeId: string; mode: DropMode } | null>(null);
  const measured = useElementSize(board);
  const needle = normalizeSearchQuery(query);
  const sectionById = useMemo(() => new Map(sections.map((section) => [section.key, section])), [sections]);
  const { cells, divider } = useMemo(
    () => layoutThemeBoard(sections.map((section) => ({ id: section.key, rate: rateOf(section), tradedMillionWon: section.theme.summary?.tradedMillionWon ?? 0 })), settings.size, measured.w, measured.h),
    [sections, settings.size, measured.w, measured.h],
  );
  const count = (wanted: string) => sections.filter((section) => sideOf(rateOf(section)) === wanted).length;
  const still = stillLabel(count("flat"), count("none"));

  const dropTargetOf = (event: DragEvent<HTMLElement>) => {
    const drag = dragRef.current;
    const themeId = (event.target as Element).closest<HTMLElement>("[data-atlas-theme]")?.dataset.atlasTheme;
    if (drag?.kind !== "stock" || themeId === undefined || themeId === drag.fromThemeId) return null;
    return { drag, themeId, mode: copyKeyHeld(event) ? "copy" as const : "move" as const };
  };
  const onDragOver = (event: DragEvent<HTMLElement>) => {
    const target = dropTargetOf(event);
    if (target) event.preventDefault();
    setDrop((current) => (current?.themeId === target?.themeId && current?.mode === target?.mode ? current : target && { themeId: target.themeId, mode: target.mode }));
  };
  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDrop(null);
  };
  const onDrop = (event: DragEvent<HTMLElement>) => {
    const target = dropTargetOf(event);
    setDrop(null);
    if (!target) return;
    event.preventDefault();
    edit.transferStock(target.drag.fromThemeId, target.themeId, target.drag.code, { copy: target.mode === "copy" });
    dragRef.current = null;
    onStockDragChange(false);
  };

  const step = (event: KeyboardEvent<HTMLElement>) => {
    const direction = ARROW_TO_DIRECTION[event.key];
    const from = (event.target as Element).closest<HTMLElement>(".hm-cell-open")?.dataset.zoomTrigger;
    if (!direction || !from) return;
    event.preventDefault();
    const next = nearestInDirection(cells, from, direction);
    if (next !== null) board.current?.querySelector<HTMLElement>(`.hm-cell-open[data-zoom-trigger="${CSS.escape(next)}"]`)?.focus();
  };

  return (
    <div
      ref={board}
      className="hm-atlas hm-theme-board"
      style={{ minHeight: Math.max(320, boardMinHeight(sections.map(rateOf), measured.w)) }}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onKeyDown={step}
    >
      {divider && (
        <p className="hm-board-divider" style={{ top: divider.y, height: divider.h }}>
          <b data-side="up">오른 테마 {count("up")}</b>
          {still && <span>{still}</span>}
          <b data-side="down">내린 테마 {count("down")}</b>
        </p>
      )}
      {cells.map((cell) => (
        <ThemeCell
          key={cell.key}
          section={sectionById.get(cell.key)!}
          rows={rowsById.get(cell.key)!}
          rect={cell}
          range={settings.range}
          needle={needle}
          reason={sectors.get(sectionById.get(cell.key)!.title)?.summary}
          selected={cell.key === selectedId}
          dropMode={drop?.themeId === cell.key ? drop.mode : undefined}
          onSelect={onSelect}
        />
      ))}
    </div>
  );
}

export const ThemeBoard = memo(function ThemeBoard(props: ThemeBoardProps) {
  const { sections, names, onSelect } = props;
  const rowsById = useMemo(() => new Map(sections.map((section) => [section.key, boardRows(section.theme, names)])), [sections, names]);
  const filled = useMemo(() => sections.filter((section) => rowsById.get(section.key)!.length > 0), [sections, rowsById]);
  const empty = useMemo(() => sections.filter((section) => rowsById.get(section.key)!.length === 0), [sections, rowsById]);
  return (
    <section className="hm-atlas-wrap" aria-label="통합 지도">
      {filled.length > 0 ? <FilledBoard {...props} sections={filled} rowsById={rowsById} /> : <p className="hm-group-empty">종목이 담긴 테마가 없습니다</p>}
      <EmptyThemeList sections={empty} onOpen={onSelect} />
    </section>
  );
});
