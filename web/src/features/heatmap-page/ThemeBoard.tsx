import { type CSSProperties, type KeyboardEvent, memo, type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { shownPriceOf } from "../../lib/expectedQuote";
import { formatPercent } from "../../lib/format";
import { needsStrongInk, rateFill, rateSide, rateStrength } from "../../lib/heat/colors";
import { rateSlotOf } from "../../lib/heat/tileFit";
import { arrange, boardRows, type SnapshotRow } from "./arrange";
import { EmptyThemeList } from "./EmptyThemeList";
import type { HeatmapSection } from "./HeatmapPage";
import { ARROW_TO_DIRECTION, nearestInDirection } from "./mapNav";
import { dimmedCodesForTheme, filterThemeRows, normalizeSearchQuery } from "./search";
import type { HeatmapSettings } from "./settings";
import { BLOOM_HEAD_HEIGHT, BLOOM_PAD, bloomRect, boardMinHeight, fitCellText, fittingMovers, layoutThemeBoard, moversOf, stripOf } from "./themeBoard";
import { ThemeMap } from "./ThemeMap";
import type { ThemeChoice } from "./themeQuickEdit";
import type { TileRect } from "./treemap";
import { useElementSize } from "./useElementSize";
import type { InlineEditActions } from "./useHeatmapInlineEdit";
import { useLiveQuote } from "./useLiveQuote";
import { useTileTextWidth } from "./useTileTextWidth";
import { stillLabel } from "./wings";
import "./themeBoard.css";

const OPEN_DELAY_MS = 90;
const MOVE_DELAY_MS = 170;
const STRIP_LEAST_INK = 32;
const STRIP_MORE_INK = 53;

interface ThemeBoardProps {
  sections: readonly HeatmapSection[];
  settings: HeatmapSettings;
  names: ReadonlyMap<SymbolCode, string>;
  themes: readonly ThemeChoice[];
  query: string;
  edit: InlineEditActions;
  onZoom(themeId: string): void;
}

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
  onZoom(themeId: string): void;
}

const ThemeCell = memo(function ThemeCell({ section, rows, rect, range, needle, onZoom }: ThemeCellProps) {
  const rate = rateOf(section);
  const text = rateText(rate);
  const slot = rateSlotOf(text);
  const widthOf = useTileTextWidth();
  const found = useMemo(() => (needle ? filterThemeRows(section.title, rows, needle) : null), [needle, section.title, rows]);
  const foundStocks = found !== null && found.length > 0 && found.length < rows.length;
  const fitted = useMemo(() => fitCellText(section.title, slot, rect.w, rect.h, widthOf), [section.title, slot, rect.w, rect.h, widthOf]);
  const movers = useMemo(() => fittingMovers(foundStocks ? found : moversOf(rows, rate), fitted, slot, widthOf), [foundStocks, found, rows, rate, fitted, slot, widthOf]);
  const strip = useMemo(() => stripOf(rows), [rows]);
  return (
    <div
      className="hm-atlas-cell hm-theme-cell"
      data-atlas-theme={section.key}
      data-side={sideOf(rate)}
      data-strong={rate !== null && needsStrongInk(rate, range)}
      data-dim={found !== null && found.length === 0 && !section.title.toLowerCase().includes(needle) ? "true" : undefined}
      style={{ ...boxOf(rect), backgroundColor: rate === null ? "var(--raised)" : rateFill(rate, range) }}
    >
      <button type="button" className="hm-cell-open" data-zoom-trigger={section.key} aria-label={`${section.title} 확대, ${text}`} style={{ padding: fitted.pad }} onClick={() => onZoom(section.key)}>
        <b className="hm-cell-name" style={{ fontSize: `${fitted.nameSize}px` }}>{fitted.nameLines.map((line, index) => <span key={index}>{line}</span>)}</b>
        <span className="hm-cell-rate" style={{ fontSize: `${fitted.rateSize}px` }}>{text}</span>
        {movers.length > 0 && <span className="hm-cell-movers" style={{ width: fitted.moverWidth }}>{movers.map((row) => <Mover key={row.code} row={row} />)}</span>}
        <span className="hm-cell-strip">{strip.map((piece) => <i key={piece.code} style={{ flexGrow: piece.share, backgroundColor: pieceColor(piece.rate, rate, range) }} />)}</span>
      </button>
    </div>
  );
});

interface ThemeBloomProps extends Omit<ThemeBoardProps, "sections"> {
  section: HeatmapSection;
  rows: readonly SnapshotRow[];
  home: TileRect;
  rect: TileRect;
  onMenuChange(open: boolean): void;
}

function ThemeBloom({ section, rows, home, rect, settings, names, themes, query, edit, onZoom, onMenuChange }: ThemeBloomProps) {
  const rate = rateOf(section);
  const current = useMemo((): ThemeChoice => ({ id: section.key, name: section.title, symbols: section.symbols }), [section.key, section.title, section.symbols]);
  const size = useMemo(() => ({ w: rect.w - BLOOM_PAD * 2, h: rect.h - BLOOM_HEAD_HEIGHT - BLOOM_PAD }), [rect.w, rect.h]);
  const arrangement = useMemo(() => arrange(rows, settings.size, settings.sort, size.w, size.h), [rows, settings.size, settings.sort, size]);
  const dimmed = useMemo(() => dimmedCodesForTheme(section.title, rows, query), [section.title, rows, query]);
  const folded = `inset(${home.y - rect.y}px ${rect.x + rect.w - home.x - home.w}px ${rect.y + rect.h - home.y - home.h}px ${home.x - rect.x}px round 14px)`;
  return (
    <div className="hm-bloom" data-atlas-theme={section.key} role="group" aria-label={`${section.title} 종목`} style={{ ...boxOf(rect), "--hm-folded": folded } as CSSProperties}>
      <button type="button" className="hm-bloom-title" tabIndex={-1} style={{ height: BLOOM_HEAD_HEIGHT }} onClick={() => onZoom(section.key)}>
        <b>{section.title}</b>
        <span data-side={sideOf(rate)}>{rateText(rate)}</span>
      </button>
      <div style={{ height: size.h, margin: `0 ${BLOOM_PAD}px` }}>
        <ThemeMap
          theme={current}
          arrangement={arrangement}
          range={settings.range}
          themeTraded={section.theme.summary?.tradedMillionWon ?? 0}
          dimmed={dimmed}
          themes={themes}
          names={names}
          mapWidth={size.w}
          mapHeight={size.h}
          measuredSize={size}
          fill
          edit={edit}
          onMenuChange={onMenuChange}
        />
      </div>
    </div>
  );
}

function useBloom() {
  const [themeId, setThemeId] = useState<string | null>(null);
  const board = useRef<HTMLDivElement>(null);
  const wanted = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const menuOpen = useRef(false);

  const want = useCallback((next: string | null, delay: number) => {
    if (menuOpen.current || wanted.current === next) return;
    wanted.current = next;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setThemeId(next), delay);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onPointerOver = (event: PointerEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (event.pointerType === "touch" || event.buttons !== 0 || !event.currentTarget.contains(target)) return;
    want(target.closest<HTMLElement>("[data-atlas-theme]")?.dataset.atlasTheme ?? null, themeId === null ? OPEN_DELAY_MS : MOVE_DELAY_MS);
  };
  const onPointerDown = () => {
    window.clearTimeout(timer.current);
    wanted.current = themeId;
  };
  const onPointerLeave = () => want(null, 0);
  const onMenuChange = useCallback((open: boolean) => {
    menuOpen.current = open;
    if (!open && !board.current?.matches(":hover")) want(null, 0);
  }, [want]);
  return { board, themeId, onPointerOver, onPointerDown, onPointerLeave, onMenuChange };
}

interface FilledBoardProps extends ThemeBoardProps {
  rowsById: ReadonlyMap<string, readonly SnapshotRow[]>;
}

function FilledBoard({ sections, rowsById, settings, names, themes, query, edit, onZoom }: FilledBoardProps) {
  const { board, themeId, onPointerOver, onPointerDown, onPointerLeave, onMenuChange } = useBloom();
  const measured = useElementSize(board);
  const needle = normalizeSearchQuery(query);
  const sectionById = useMemo(() => new Map(sections.map((section) => [section.key, section])), [sections]);
  const { cells, divider } = useMemo(
    () => layoutThemeBoard(sections.map((section) => ({ id: section.key, rate: rateOf(section), tradedMillionWon: section.theme.summary?.tradedMillionWon ?? 0 })), settings.size, measured.w, measured.h),
    [sections, settings.size, measured.w, measured.h],
  );
  const count = (wanted: string) => sections.filter((section) => sideOf(rateOf(section)) === wanted).length;
  const still = stillLabel(count("flat"), count("none"));
  const bloomed = themeId === null ? undefined : sectionById.get(themeId);
  const home = cells.find((cell) => cell.key === themeId);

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
      onPointerOver={onPointerOver}
      onPointerDown={onPointerDown}
      onPointerLeave={onPointerLeave}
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
        <ThemeCell key={cell.key} section={sectionById.get(cell.key)!} rows={rowsById.get(cell.key)!} rect={cell} range={settings.range} needle={needle} onZoom={onZoom} />
      ))}
      {bloomed && home && (
        <ThemeBloom
          key={bloomed.key}
          section={bloomed}
          rows={rowsById.get(bloomed.key)!}
          home={home}
          rect={bloomRect(home, bloomed.symbols.length, measured.w, measured.h)}
          settings={settings}
          names={names}
          themes={themes}
          query={query}
          edit={edit}
          onZoom={onZoom}
          onMenuChange={onMenuChange}
        />
      )}
    </div>
  );
}

export const ThemeBoard = memo(function ThemeBoard(props: ThemeBoardProps) {
  const { sections, names, onZoom } = props;
  const rowsById = useMemo(() => new Map(sections.map((section) => [section.key, boardRows(section.theme, names)])), [sections, names]);
  const filled = useMemo(() => sections.filter((section) => rowsById.get(section.key)!.length > 0), [sections, rowsById]);
  const empty = useMemo(() => sections.filter((section) => rowsById.get(section.key)!.length === 0), [sections, rowsById]);
  return (
    <section className="hm-atlas-wrap" aria-label="통합 지도">
      {filled.length > 0 ? <FilledBoard {...props} sections={filled} rowsById={rowsById} /> : <p className="hm-group-empty">종목이 담긴 테마가 없습니다</p>}
      <EmptyThemeList sections={empty} onZoom={onZoom} />
    </section>
  );
});
