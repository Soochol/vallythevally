import { type PointerEvent, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useElementSize } from "../heatmap-page/useElementSize";
import { readableThemeName, signedRate } from "../market-page/marketFormat";
import { MarketSection } from "../market-page/MarketSection";
import { sectionOf } from "../market-page/marketSections";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Segmented } from "../ui/Segmented";
import {
  buildHomeThemeRows,
  buildThemeTitle,
  HOME_THEME_LIMIT,
  type HomeThemeRow,
  layoutThemeStrip,
  THEME_MIDDLE_Y,
  THEME_ROW_HEIGHT,
  type ThemeDirection,
  themeRateX,
  themeTicks,
} from "./homeModel";
import type { HomeStock } from "./homeStocks";
import { type HomeStockAnchor, HomeStockTip } from "./HomeStockTip";
import { rateTickLabel } from "./swarmLayout";
import type { HomeThemeBoard } from "./useHomeThemeBoard";

const SECTION = sectionOf("themes");

const DIRECTIONS = [
  { value: "up", label: "오른 테마" },
  { value: "down", label: "내린 테마" },
] as const;

const EMPTY_TITLE: Readonly<Record<ThemeDirection, string>> = {
  up: "오른 테마가 없습니다",
  down: "내린 테마가 없습니다",
};

function ThemeStripFigure({ row, width, direction }: { readonly row: HomeThemeRow; readonly width: number; readonly direction: ThemeDirection }) {
  const { dots, labels } = layoutThemeStrip(row.stocks, width, direction);
  const xs = dots.map((dot) => dot.x);
  return (
    <svg className="home-theme-strip" aria-hidden="true">
      {themeTicks(width).map((tick) => (
        <line key={tick} className="home-theme-grid" data-zero={tick === 0} x1={themeRateX(tick, width)} x2={themeRateX(tick, width)} y1={0} y2={THEME_ROW_HEIGHT} />
      ))}
      {dots.length > 1 && <line className="home-theme-span" x1={Math.min(...xs)} x2={Math.max(...xs)} y1={THEME_MIDDLE_Y} y2={THEME_MIDDLE_Y} />}
      {dots.map((dot) => (
        <circle
          key={dot.stock.code}
          className="home-theme-dot"
          data-tone={dot.stock.rate > 0 ? "up" : dot.stock.rate < 0 ? "down" : "flat"}
          data-theme-dot={dot.stock.code}
          cx={dot.x}
          cy={THEME_MIDDLE_Y}
          r={dot.r}
        />
      ))}
      {labels.map((label) => (
        <text key={label.text} className="home-theme-label" x={label.x} y={label.y} textAnchor="middle">
          {label.text}
        </text>
      ))}
    </svg>
  );
}

function ThemeRows({ rows, stocks, direction }: { readonly rows: readonly HomeThemeRow[]; readonly stocks: ReadonlyMap<SymbolCode, HomeStock>; readonly direction: ThemeDirection }) {
  const navigate = useNavigate();
  const box = useRef<HTMLDivElement>(null);
  const axis = useRef<SVGSVGElement>(null);
  const size = useElementSize(box);
  const { w: width } = useElementSize(axis);
  const [hot, setHot] = useState<HomeStockAnchor | null>(null);

  const trackDot = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    const stock = stocks.get(target.getAttribute("data-theme-dot") ?? "");
    if (stock === undefined || box.current === null) {
      setHot(null);
      return;
    }
    const frame = box.current.getBoundingClientRect();
    const dot = target.getBoundingClientRect();
    setHot({ stock, x: dot.left + dot.width / 2 - frame.left, y: dot.top + dot.height / 2 - frame.top, r: dot.width / 2 });
  };

  return (
    <div ref={box} className="home-themes" onPointerOver={trackDot} onPointerLeave={() => setHot(null)}>
      <div className="home-theme-axis" aria-hidden="true">
        <svg ref={axis}>
          {width > 0 &&
            themeTicks(width).map((tick) => (
              <text key={tick} x={themeRateX(tick, width)} y={14} textAnchor="middle">
                {rateTickLabel(tick)}
              </text>
            ))}
        </svg>
      </div>
      <ol>
        {rows.map((row) => (
          <li key={row.id}>
            <button type="button" className="home-theme" data-home-theme={row.id} onClick={() => navigate("/heatmap")}>
              <span className="home-theme-name">{readableThemeName(row.name)}</span>
              <span className="home-theme-rate num" data-tone={row.rate > 0 ? "up" : "down"}>
                {signedRate(row.rate)}
              </span>
              {width > 0 && <ThemeStripFigure row={row} width={width} direction={direction} />}
            </button>
          </li>
        ))}
      </ol>
      {hot !== null && <HomeStockTip anchor={hot} width={size.w} height={size.h} />}
    </div>
  );
}

export function HomeThemes({
  board,
  stocks,
}: {
  readonly board: HomeThemeBoard;
  readonly stocks: ReadonlyMap<SymbolCode, HomeStock>;
}) {
  const [direction, setDirection] = useState<ThemeDirection>("up");
  const themes = board.data?.themes;
  const rows = useMemo(() => buildHomeThemeRows(themes ?? [], stocks, direction), [themes, stocks, direction]);

  const body = (() => {
    if (themes === undefined && board.isError) {
      return <ErrorState message="테마를 받지 못했습니다" retry={() => void board.refetch()} />;
    }
    if (themes === undefined) return <Skeleton label="테마를 불러오는 중" shape="row" rows={HOME_THEME_LIMIT} />;
    if (themes.length === 0) return <EmptyState kind="none" title="표시할 테마가 없습니다" />;
    if (rows.length === 0) return <EmptyState kind="none" title={EMPTY_TITLE[direction]} />;
    return <ThemeRows rows={rows} stocks={stocks} direction={direction} />;
  })();

  return (
    <MarketSection
      section={SECTION}
      headline={buildThemeTitle(rows, direction)}
      actions={<Segmented<ThemeDirection> label="테마 방향" mode="pressed" size="sm" options={DIRECTIONS} value={direction} onChange={setDirection} />}
    >
      {body}
    </MarketSection>
  );
}
