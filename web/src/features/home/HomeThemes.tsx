import { useQuery } from "@tanstack/react-query";
import { type PointerEvent, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePublicMode } from "../../api/serverMode";
import { newsReasonListQuery } from "../../session/moveReasons";
import { useAccountStore } from "../../stores/account";
import { useElementSize } from "../heatmap-page/useElementSize";
import { readableThemeName, signedRate } from "../market-page/marketFormat";
import { MarketSection } from "../market-page/MarketSection";
import { sectionOf } from "../market-page/marketSections";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import {
  buildHomeThemeRows,
  buildThemeTitle,
  HOME_THEME_LIMIT,
  type HomeThemeRow,
  layoutThemeStrip,
  pickThemeReason,
  THEME_MIDDLE_Y,
  THEME_ROW_HEIGHT,
  type ThemeDirection,
  type ThemeReason,
  themeRateX,
  themeTicks,
} from "./homeModel";
import type { HomeStock } from "./homeStocks";
import { type HomeStockAnchor, HomeStockTip } from "./HomeStockTip";
import { HomeThemeReasons } from "./HomeThemeReasons";
import { rateTickLabel } from "./swarmLayout";
import type { HomeThemeBoard } from "./useHomeThemeBoard";
import { useSeen } from "./useSeen";

const SECTION = sectionOf("themes");

interface ThemeGroup {
  readonly direction: ThemeDirection;
  readonly title: string;
  readonly rows: readonly { readonly theme: HomeThemeRow; readonly reason: ThemeReason | null }[];
}

function useNewsReasons(direction: ThemeDirection, enabled: boolean) {
  const items = useQuery({ ...newsReasonListQuery(direction), enabled }).data?.items;
  return useMemo(() => new Map((enabled ? items ?? [] : []).map((entry) => [entry.symbol, entry])), [items, enabled]);
}

function ThemeStripFigure({ row, reason: themeReason, width, direction }: { readonly row: HomeThemeRow; readonly reason: ThemeReason | null; readonly width: number; readonly direction: ThemeDirection }) {
  const { dots, labels, reason } = layoutThemeStrip(row.stocks, width, direction, themeReason);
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
      {reason !== null && (
        <text className="home-theme-label home-theme-reason" x={reason.x} y={reason.y} textAnchor={reason.anchor}>
          {reason.text}
        </text>
      )}
    </svg>
  );
}

function ThemeRows({ groups, stocks, signedIn }: { readonly groups: readonly ThemeGroup[]; readonly stocks: ReadonlyMap<SymbolCode, HomeStock>; readonly signedIn: boolean }) {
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
      {groups.map(({ direction, title, rows }) => (
        <section key={direction} className="home-theme-group" aria-label={title} data-theme-group={direction}>
          <h3>{title}</h3>
          <ol>
            {rows.map(({ theme, reason }) => (
              <li key={theme.id}>
                <button type="button" className="home-theme" data-home-theme={theme.id} onClick={() => navigate("/heatmap")}>
                  <span className="home-theme-name">{readableThemeName(theme.name)}</span>
                  <span className="home-theme-rate num" data-tone={theme.rate > 0 ? "up" : "down"}>
                    {signedRate(theme.rate)}
                  </span>
                  {reason !== null && <span className="sr-only">{`${theme.stocks.find((stock) => stock.code === reason.code)?.name ?? ""} ${reason.text}`}</span>}
                  {width > 0 && <ThemeStripFigure row={theme} reason={reason} width={width} direction={direction} />}
                </button>
              </li>
            ))}
          </ol>
        </section>
      ))}
      {hot !== null && (
        <HomeStockTip anchor={hot} width={size.w} height={size.h}>
          {signedIn && <HomeThemeReasons key={hot.stock.code} symbol={hot.stock.code} />}
        </HomeStockTip>
      )}
    </div>
  );
}

export function HomeThemes({
  board,
  stocks,
  signedIn,
}: {
  readonly board: HomeThemeBoard;
  readonly stocks: ReadonlyMap<SymbolCode, HomeStock>;
  readonly signedIn: boolean;
}) {
  const sectionRef = useRef<HTMLElement>(null);
  const { seen } = useSeen(sectionRef);
  const publicMode = usePublicMode();
  const accountPending = useAccountStore((s) => s.status === null);
  const reasonsShown = signedIn && !(publicMode && accountPending);
  const upReasons = useNewsReasons("up", reasonsShown && seen);
  const downReasons = useNewsReasons("down", reasonsShown && seen);
  const themes = board.data?.themes;
  const rising = useMemo(() => buildHomeThemeRows(themes ?? [], stocks, "up"), [themes, stocks]);
  const falling = useMemo(() => buildHomeThemeRows(themes ?? [], stocks, "down"), [themes, stocks]);
  const groups = useMemo<readonly ThemeGroup[]>(
    () =>
      [
        { direction: "up" as const, title: "오른 테마", rows: rising.map((theme) => ({ theme, reason: pickThemeReason(theme.stocks, upReasons, "up") })) },
        { direction: "down" as const, title: "내린 테마", rows: falling.map((theme) => ({ theme, reason: pickThemeReason(theme.stocks, downReasons, "down") })) },
      ].filter(({ rows }) => rows.length > 0),
    [rising, falling, upReasons, downReasons],
  );

  const body = (() => {
    if (themes === undefined && board.isError) {
      return <ErrorState message="테마를 받지 못했습니다" retry={() => void board.refetch()} />;
    }
    if (themes === undefined) return <Skeleton label="테마를 불러오는 중" shape="row" rows={HOME_THEME_LIMIT} />;
    if (themes.length === 0) return <EmptyState kind="none" title="표시할 테마가 없습니다" />;
    if (groups.length === 0) return <EmptyState kind="none" title="오르거나 내린 테마가 없습니다" />;
    return <ThemeRows groups={groups} stocks={stocks} signedIn={reasonsShown} />;
  })();

  return (
    <MarketSection section={SECTION} headline={buildThemeTitle(rising, falling)} sectionRef={sectionRef}>
      {body}
    </MarketSection>
  );
}
