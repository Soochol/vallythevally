import { type RefObject, useRef, useState } from "react";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { useElementSize } from "../heatmap-page/useElementSize";
import { formatCount, formatLevel, signedPoints, signedRate } from "../market-page/marketFormat";
import { EmptyState, ErrorState } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { type BreadthClause, buildIndexLine, type HomeHeroVariant, type HomeIndexFigure } from "./homeModel";
import type { HomeStock } from "./homeStocks";
import { HomeSwarm } from "./HomeSwarm";

const LINE_WIDTH = 236;
const LINE_HEIGHT = 58;
const HEAD_GAP_PX = { full: 22, band: 10 } as const;

export type HomeHeroState =
  | { readonly kind: "disconnected" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | { readonly kind: "empty" }
  | { readonly kind: "ready"; readonly stocks: readonly HomeStock[] };

function HeroNotice({ state }: { readonly state: Exclude<HomeHeroState, { kind: "ready" }> }) {
  switch (state.kind) {
    case "disconnected":
      return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    case "loading":
      return <EmptyState kind="waiting" title="종목 시세를 불러오는 중입니다" />;
    case "failed":
      return <ErrorState message="종목 시세를 받지 못했습니다" retry={state.retry} />;
    case "empty":
      return <EmptyState kind="none" title="표시할 종목이 없습니다" />;
  }
}

function IndexFigure({ figure }: { readonly figure: HomeIndexFigure }) {
  const sendSymbol = useSendSymbol();
  const line = buildIndexLine(figure.closes, figure.prevClose, LINE_WIDTH, LINE_HEIGHT);
  return (
    <button
      type="button"
      className="home-index"
      data-home-index={figure.id}
      onClick={() => sendSymbol({ code: figure.symbol, name: figure.label })}
    >
      <span className="home-index-name">{figure.label}</span>
      <span className="home-index-level num">{figure.level === null ? "—" : formatLevel(figure.level)}</span>
      <span className="home-index-change num" data-tone={figure.direction}>
        {figure.pointChange !== null && figure.changeRate !== null
          ? `${signedPoints(figure.pointChange)} (${signedRate(figure.changeRate)})`
          : "—"}
      </span>
      {line !== null && (
        <svg
          className="home-index-line"
          data-tone={figure.direction}
          viewBox={`0 0 ${LINE_WIDTH} ${LINE_HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {line.baselineY !== null && <path className="home-index-base" d={`M0 ${line.baselineY.toFixed(1)}H${LINE_WIDTH}`} />}
          <path className="home-index-path" d={line.path} />
        </svg>
      )}
    </button>
  );
}

export function HomeHero({
  sectionRef,
  variant,
  animate,
  title,
  figures,
  state,
  receivedAt,
  onPickStock,
}: {
  readonly sectionRef: RefObject<HTMLElement | null>;
  readonly variant: HomeHeroVariant;
  readonly animate: boolean;
  readonly title: readonly [BreadthClause, BreadthClause] | null;
  readonly figures: readonly HomeIndexFigure[];
  readonly state: HomeHeroState;
  readonly receivedAt: number | null;
  readonly onPickStock: (stock: HomeStock) => void;
}) {
  const headRef = useRef<HTMLDivElement>(null);
  const size = useElementSize(sectionRef);
  const head = useElementSize(headRef);
  const [replays, setReplays] = useState(0);

  return (
    <section ref={sectionRef} className="home-hero" data-home-section="hero" data-variant={variant} aria-label="오늘 시장">
      {state.kind === "ready" ? (
        <HomeSwarm
          stocks={state.stocks}
          width={size.w}
          height={size.h}
          top={head.h + HEAD_GAP_PX[variant]}
          animate={animate}
          replays={replays}
          onPick={onPickStock}
        />
      ) : (
        <div className="home-hero-notice">
          <HeroNotice state={state} />
        </div>
      )}
      <div ref={headRef} className="home-hero-head">
        <h2 className="home-hero-title" data-testid="home-breadth-title">
          {title === null
            ? "오늘 국내 증시"
            : title.map((clause, index) => (
                <span key={clause.direction} className="home-hero-clause">
                  {index > 0 && " "}
                  <span data-tone={clause.direction}>{clause.countText}</span>
                  {clause.verbText}
                </span>
              ))}
        </h2>
        <div className="home-hero-indices">
          {figures.map((figure) => (
            <IndexFigure key={figure.id} figure={figure} />
          ))}
        </div>
      </div>
      {state.kind === "ready" && (
        <div className="home-hero-foot">
          <p>
            <span>점 하나가 종목 하나이고 크기는 거래대금입니다. 순위와 테마에 든 {formatCount(state.stocks.length)}종목</span>
            {receivedAt !== null && <DataAgeNote recordedAt={receivedAt} cadence="marketOverview" />}
          </p>
          {animate && (
            <button type="button" className="home-replay" onClick={() => setReplays((count) => count + 1)}>
              어제 종가부터 다시 보기
            </button>
          )}
        </div>
      )}
    </section>
  );
}
