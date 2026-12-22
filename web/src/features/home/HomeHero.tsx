import { useId, useRef, useState } from "react";
import type { RankingRow } from "../../api/generated/RankingRow";
import { useElementSize } from "../heatmap-page/useElementSize";
import { LoginPopover } from "../landing/LoginPopover";
import { useLoginStart } from "../landing/useLoginStart";
import { formatLevel, signedPoints, signedRate } from "../market-page/marketFormat";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { Badge, type BadgeTone } from "../ui/Badge";
import { panelDomId, tabDomId, Tabs } from "../ui/Tabs";
import { useSelectionStore } from "../../stores/selection";
import { SearchIcon } from "../../ui/icons";
import { HomeHeroChart } from "./HomeHeroChart";
import { HomeTape } from "./HomeTape";
import {
  buildIntradayChartGeometry,
  HOME_MARKET_TABS,
  type HomeFlowClause,
  type HomeHeroVariant,
  type HomeIndexRow,
  type HomeMarketMeta,
  type HomeMarketTab,
} from "./homeModel";
import { useCountUp } from "./useCountUp";

const FALLBACK_CHART_WIDTH = 640;
const FALLBACK_CHART_HEIGHT = 280;
const MARKET_TAB_ITEMS = HOME_MARKET_TABS.map((tab) => ({ id: tab.id, label: tab.label }));

const isMarketTab = (id: string): id is HomeMarketTab => id === "kospi" || id === "kosdaq";

function badgeToneFor(kind: HomeMarketMeta["sessionBadge"]["kind"]): BadgeTone {
  if (kind === "live") return "success";
  if (kind === "offline") return "warning";
  return "neutral";
}

export type HomeHeroChartState =
  | { readonly kind: "disconnected" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | { readonly kind: "ready"; readonly points: readonly { readonly close: number }[]; readonly base: number | null | undefined };

export interface HomeHeroProps {
  readonly variant: HomeHeroVariant;
  readonly animate: boolean;
  readonly meta: HomeMarketMeta;
  readonly selectedMarket: HomeMarketTab;
  readonly onSelectMarket: (market: HomeMarketTab) => void;
  readonly selectedRow: HomeIndexRow;
  readonly basisLabel: string;
  readonly nxtPreMarket: boolean;
  readonly chart: HomeHeroChartState;
  readonly sentence: readonly HomeFlowClause[];
  readonly tapeRows: readonly RankingRow[];
  readonly onPickRow: (row: RankingRow) => void;
}

function HeroLogin() {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const { leaving, error, login } = useLoginStart();
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="btn btn-primary home-hero-login"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        로그인하고 시작하기
      </button>
      {open && (
        <LoginPopover
          anchor={anchor}
          failure={null}
          leaving={leaving}
          error={error}
          onLogin={(provider) => void login(provider)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function HeroPlot({ chart, row, animate }: { chart: HomeHeroChartState; row: HomeIndexRow; animate: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const size = useElementSize(box);
  const width = size.w > 0 ? size.w : FALLBACK_CHART_WIDTH;
  const height = size.h > 0 ? size.h : FALLBACK_CHART_HEIGHT;
  const geometry =
    chart.kind === "ready" ? buildIntradayChartGeometry(chart.points, chart.base, width, height) : null;

  const body = (() => {
    switch (chart.kind) {
      case "disconnected":
        return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
      case "unavailable":
        return <EmptyState kind="none" title="지금 연결에서는 지수를 볼 수 없습니다" />;
      case "loading":
        return <Skeleton label="장중 지수를 불러오는 중" shape="chart" minHeight={FALLBACK_CHART_HEIGHT / 2} />;
      case "failed":
        return <ErrorState message="장중 지수를 받지 못했습니다" retry={chart.retry} />;
      case "ready":
        if (geometry === null || geometry.empty) return <EmptyState kind="none" title="장중 지수 자료가 없습니다" />;
        return (
          <HomeHeroChart
            key={row.id}
            geometry={geometry}
            width={width}
            height={height}
            direction={row.direction}
            label={`${row.label} 장중 지수 추이`}
            animate={animate}
          />
        );
    }
  })();

  return (
    <div className="home-hero-chart" ref={box}>
      {body}
    </div>
  );
}

export function HomeHero({
  variant,
  animate,
  meta,
  selectedMarket,
  onSelectMarket,
  selectedRow,
  basisLabel,
  nxtPreMarket,
  chart,
  sentence,
  tapeRows,
  onPickRow,
}: HomeHeroProps) {
  const tabPrefix = useId();
  const openSearch = useSelectionStore((s) => s.openSearch);
  const level = useCountUp(selectedRow.level, selectedRow.id, animate);

  return (
    <section className="home-hero" data-home-section="hero" data-variant={variant} aria-label="오늘 시장">
      <div className="home-hero-glow" aria-hidden="true" />
      <div className="home-hero-main">
        <div className="home-hero-copy">
          <div className="home-hero-eyebrow">
            <span className="home-hero-date">{meta.dateLabel}</span>
            <Badge tone={badgeToneFor(meta.sessionBadge.kind)} dot>
              {meta.sessionBadge.label}
            </Badge>
            {nxtPreMarket && <Badge tone="accent">NXT 장전</Badge>}
          </div>
          <Tabs
            label="지수 선택"
            idPrefix={tabPrefix}
            items={MARKET_TAB_ITEMS}
            value={selectedMarket}
            onChange={(next) => {
              if (isMarketTab(next)) onSelectMarket(next);
            }}
          />
          <div
            className="home-hero-figure"
            id={panelDomId(tabPrefix, selectedMarket)}
            role="tabpanel"
            aria-labelledby={tabDomId(tabPrefix, selectedMarket)}
          >
            <strong className="home-hero-level num" data-testid="home-index-level" aria-live="off">
              {level === null ? "—" : formatLevel(level)}
            </strong>
            <span
              className="home-hero-change num"
              data-tone={selectedRow.pointChange === null ? "flat" : selectedRow.direction}
            >
              {selectedRow.pointChange !== null && selectedRow.changeRate !== null
                ? `${signedPoints(selectedRow.pointChange)} (${signedRate(selectedRow.changeRate)})`
                : "—"}
              <span className="home-hero-basis">{basisLabel}</span>
            </span>
          </div>
          {sentence.length > 0 && (
            <p className="home-hero-sentence" data-testid="home-flow-sentence">
              {sentence.map((clause, index) => (
                <span key={clause.subject} className="home-hero-clause">
                  {index > 0 && " "}
                  {clause.subjectText}{" "}
                  <b className="num" data-tone={clause.direction}>
                    {clause.amountText}
                  </b>{" "}
                  {clause.verbText}
                </span>
              ))}
            </p>
          )}
          <div className="home-hero-actions">
            <button type="button" className="home-hero-find" onClick={() => openSearch("page")}>
              <SearchIcon size={18} />
              종목 이름이나 코드로 찾기
            </button>
            {variant === "full" && <HeroLogin />}
          </div>
        </div>
        <HeroPlot chart={chart} row={selectedRow} animate={animate} />
      </div>
      <HomeTape rows={tapeRows} animate={animate} onPick={onPickRow} />
    </section>
  );
}
