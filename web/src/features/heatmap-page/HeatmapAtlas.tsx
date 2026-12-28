import { memo, useMemo, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatPercent } from "../../lib/format";
import { needsStrongInk, rateFill, rateSide, themeFill } from "../../lib/heat/colors";
import { fitTileText, rateSlotOf, type TileTextSizes } from "../../lib/heat/tileFit";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { ExpandIcon } from "../../ui/icons";
import { boardRows, type SnapshotRow } from "./arrange";
import { arrangeAtlas, ATLAS_TILE_CAP, type CollapsedAtlasCell, type ExpandedAtlasCell } from "./atlas";
import type { HeatmapSection } from "./HeatmapPage";
import { dimmedCodesForTheme, filterThemeRows, normalizeSearchQuery } from "./search";
import type { HeatmapSettings } from "./settings";
import { ThemeMap } from "./ThemeMap";
import type { ThemeChoice } from "./themeQuickEdit";
import { useElementSize } from "./useElementSize";
import type { RateBand, ZeroLine } from "./waterline";
import type { InlineEditActions } from "./useHeatmapInlineEdit";
import { useTileTextWidth } from "./useTileTextWidth";

const SNAP_PX = 8;
const CELL_GAP_PX = 4;
const COLLAPSED_TEXT_SIZES: TileTextSizes = { name: 12, rate: 12 };

const percentOf = (value: number, whole: number) => `${(value / whole) * 100}%`;

interface HeatmapAtlasProps {
  sections: readonly HeatmapSection[];
  settings: HeatmapSettings;
  names: ReadonlyMap<SymbolCode, string>;
  themes: readonly ThemeChoice[];
  query: string;
  edit: InlineEditActions;
  onZoom(themeId: string): void;
}

interface ExpandedCellProps {
  cell: ExpandedAtlasCell;
  section: HeatmapSection;
  rows: readonly SnapshotRow[];
  layoutW: number;
  layoutH: number;
  range: HeatmapSettings["range"];
  themes: readonly ThemeChoice[];
  names: ReadonlyMap<SymbolCode, string>;
  query: string;
  desktop: boolean;
  edit: InlineEditActions;
  onZoom(themeId: string): void;
}

const AtlasExpandedCell = memo(function AtlasExpandedCell({
  cell,
  section,
  rows,
  layoutW,
  layoutH,
  range,
  themes,
  names,
  query,
  desktop,
  edit,
  onZoom,
}: ExpandedCellProps) {
  const current = useMemo(
    (): ThemeChoice => ({ id: section.key, name: section.title, symbols: section.symbols }),
    [section.key, section.title, section.symbols],
  );
  const dimmed = useMemo(() => dimmedCodesForTheme(section.title, rows, query), [section.title, rows, query]);
  const bodySize = useMemo(() => ({ w: cell.bodyWidth, h: cell.bodyHeight }), [cell.bodyWidth, cell.bodyHeight]);

  const weighted = section.theme.summary?.weightedRate ?? null;
  const weightedText = weighted === null ? "–" : formatPercent(weighted);
  const themeTraded = section.theme.summary?.tradedMillionWon ?? 0;

  return (
    <div
      className="hm-atlas-cell"
      data-atlas-theme={section.key}
      tabIndex={cell.hasHead ? undefined : -1}
      data-zoom-trigger={cell.hasHead ? undefined : section.key}
      style={{
        backgroundColor: themeFill(weighted, range),
        left: percentOf(cell.rect.x, layoutW),
        top: percentOf(cell.rect.y, layoutH),
        width: `calc(${percentOf(cell.rect.w, layoutW)} - var(--s1))`,
        height: `calc(${percentOf(cell.rect.h, layoutH)} - var(--s1))`,
      }}
    >
      {cell.hasHead && (desktop ? (
        <button
          type="button"
          className="hm-atlas-head"
          data-zoom-trigger={section.key}
          aria-label={`${section.title} 확대`}
          title={`${section.title} ${weightedText} · 확대`}
          onClick={() => onZoom(section.key)}
        >
          <span className="hm-atlas-head-name">{section.title}</span>
          <span className="hm-atlas-head-rate" data-side={weighted === null ? "none" : rateSide(weighted)}>{weightedText}</span>
          <ExpandIcon size={10} />
        </button>
      ) : (
        <div className="hm-atlas-head" data-zoom-trigger={section.key}>
          <span className="hm-atlas-head-name">{section.title}</span>
          <span className="hm-atlas-head-rate">{weightedText}</span>
        </div>
      ))}
      <div className="hm-atlas-body">
        <ThemeMap
          theme={current}
          arrangement={cell.arrangement}
          range={range}
          themeTraded={themeTraded}
          dimmed={dimmed}
          themes={themes}
          names={names}
          mapWidth={cell.bodyWidth}
          mapHeight={cell.bodyHeight}
          measuredSize={bodySize}
          fill
          edit={edit}
        />
      </div>
    </div>
  );
});

interface CollapsedCellProps {
  cell: CollapsedAtlasCell;
  section: HeatmapSection;
  rows: readonly SnapshotRow[];
  layoutW: number;
  layoutH: number;
  range: HeatmapSettings["range"];
  needle: string;
  onZoom(themeId: string): void;
}

const AtlasCollapsedCell = memo(function AtlasCollapsedCell({
  cell,
  section,
  rows,
  layoutW,
  layoutH,
  range,
  needle,
  onZoom,
}: CollapsedCellProps) {
  const weighted = section.theme.summary?.weightedRate ?? null;
  const weightedText = weighted === null ? "–" : formatPercent(weighted);
  const dimmed = useMemo(() => {
    if (!needle) return false;
    return filterThemeRows(section.title, rows, needle).length === 0;
  }, [section.title, rows, needle]);

  const widthOf = useTileTextWidth();
  const fitted = useMemo(
    () => fitTileText(section.title, rateSlotOf(weightedText), cell.rect.w - CELL_GAP_PX, cell.rect.h - CELL_GAP_PX, COLLAPSED_TEXT_SIZES, widthOf),
    [section.title, weightedText, cell.rect.w, cell.rect.h, widthOf],
  );

  return (
    <div
      className="hm-atlas-cell"
      data-atlas-theme={section.key}
      data-atlas-collapsed="true"
      style={{
        left: percentOf(cell.rect.x, layoutW),
        top: percentOf(cell.rect.y, layoutH),
        width: `calc(${percentOf(cell.rect.w, layoutW)} - var(--s1))`,
        height: `calc(${percentOf(cell.rect.h, layoutH)} - var(--s1))`,
      }}
    >
      <button
        type="button"
        className="hm-atlas-agg"
        data-zoom-trigger={section.key}
        data-side={weighted === null ? "none" : rateSide(weighted)}
        data-strong={weighted !== null && needsStrongInk(weighted, range)}
        data-dim={dimmed ? "true" : undefined}
        aria-label={`${section.title} ${weightedText} 확대`}
        title={`${section.title} ${weightedText} · 확대`}
        style={{ backgroundColor: weighted === null ? "var(--raised)" : rateFill(weighted, range) }}
        onClick={() => onZoom(section.key)}
      >
        {fitted && (
          <span className="hm-atlas-agg-text">
            <b className="hm-atlas-agg-name" style={{ fontSize: `${fitted.nameSize}px` }}>
              {fitted.lines.map((line, index) => <span key={index}>{line}</span>)}
            </b>
            {fitted.rateSize !== null && <span className="hm-atlas-agg-rate" style={{ fontSize: `${fitted.rateSize}px` }}>{weightedText}</span>}
          </span>
        )}
      </button>
    </div>
  );
});

function RateScale({ bands, zeroLine, layoutH }: { bands: readonly RateBand[]; zeroLine: ZeroLine | null; layoutH: number }) {
  return (
    <div className="hm-rate-scale" aria-hidden="true">
      {bands.map((band) => (band.touchesZeroLine || band.topRate === null ? null : (
        <span key={band.y} style={{ top: percentOf(band.y, layoutH) }}>{formatPercent(band.topRate)}</span>
      )))}
      {zeroLine && <span className="hm-rate-scale-zero" style={{ top: percentOf(zeroLine.y, layoutH), height: percentOf(zeroLine.h, layoutH) }}>0%</span>}
    </div>
  );
}

function ZeroLineRow({ line, layoutH, labelled }: { line: ZeroLine; layoutH: number; labelled: boolean }) {
  return (
    <div className="hm-zero-line" aria-hidden="true" style={{ top: percentOf(line.y, layoutH), height: percentOf(line.h, layoutH) }}>
      {labelled && <span>0%</span>}
    </div>
  );
}

export const HeatmapAtlas = memo(function HeatmapAtlas({
  sections,
  settings,
  names,
  themes,
  query,
  edit,
  onZoom,
}: HeatmapAtlasProps) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const canvasRef = useRef<HTMLDivElement>(null);
  const measured = useElementSize(canvasRef);
  const snappedW = Math.floor(measured.w / SNAP_PX) * SNAP_PX;
  const snappedH = Math.floor(measured.h / SNAP_PX) * SNAP_PX;

  const themeInputs = useMemo(
    () => sections.map((section) => ({ id: section.key, rate: section.theme.summary?.weightedRate ?? null, rows: boardRows(section.theme, names) })),
    [sections, names],
  );
  const sectionById = useMemo(() => new Map(sections.map((section) => [section.key, section])), [sections]);
  const rowsById = useMemo(() => new Map(themeInputs.map((entry) => [entry.id, entry.rows])), [themeInputs]);

  const layout = useMemo(
    () => arrangeAtlas(themeInputs, settings.size, settings.sort, snappedW, snappedH, ATLAS_TILE_CAP),
    [themeInputs, settings.size, settings.sort, snappedW, snappedH],
  );

  const needle = normalizeSearchQuery(query);
  const emptySections = useMemo(
    () => layout.emptyThemeIds.flatMap((id) => {
      const section = sectionById.get(id);
      return section ? [section] : [];
    }),
    [layout.emptyThemeIds, sectionById],
  );
  const hasPopulated = sections.length > emptySections.length;

  return (
    <section className="hm-atlas-wrap" aria-label="통합 지도">
      {hasPopulated ? (
        <div className="hm-atlas-plot">
          <div ref={canvasRef} className="hm-atlas">
            {layout.zeroLine && <ZeroLineRow line={layout.zeroLine} layoutH={snappedH} labelled={!desktop} />}
            {snappedW > 0 && snappedH > 0 && layout.cells.map((cell) => {
              const section = sectionById.get(cell.themeId);
              const rows = rowsById.get(cell.themeId);
              if (!section || !rows) return null;
              if (cell.kind === "collapsed") {
                return (
                  <AtlasCollapsedCell
                    key={cell.themeId}
                    cell={cell}
                    section={section}
                    rows={rows}
                    layoutW={snappedW}
                    layoutH={snappedH}
                    range={settings.range}
                    needle={needle}
                    onZoom={onZoom}
                  />
                );
              }
              return (
                <AtlasExpandedCell
                  key={cell.themeId}
                  cell={cell}
                  section={section}
                  rows={rows}
                  layoutW={snappedW}
                  layoutH={snappedH}
                  range={settings.range}
                  themes={themes}
                  names={names}
                  query={query}
                  desktop={desktop}
                  edit={edit}
                  onZoom={onZoom}
                />
              );
            })}
          </div>
          {desktop && <RateScale bands={layout.bands} zeroLine={layout.zeroLine} layoutH={snappedH} />}
        </div>
      ) : (
        <p className="hm-group-empty">종목이 담긴 테마가 없습니다</p>
      )}
      {emptySections.length > 0 && (
        <p className="hm-atlas-empty-list" role="note">
          <span>종목이 없는 테마: </span>
          {emptySections.map((section, index) => (
            <span key={section.key}>
              {index > 0 && ", "}
              <button
                type="button"
                className="hm-atlas-empty-link"
                data-zoom-trigger={section.key}
                onClick={() => onZoom(section.key)}
              >
                {section.title}
              </button>
            </span>
          ))}
        </p>
      )}
    </section>
  );
});
