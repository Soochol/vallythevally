import { useId, useRef } from "react";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import {
  buildFlowDiagram,
  buildFlowTitle,
  FLOW_LEFT,
  FLOW_MIDDLE,
  FLOW_RIGHT,
  FLOW_WIDTH,
  type FlowBundle,
  type FlowMarket,
} from "./homeFlow";
import { formatEok } from "../market-page/marketFormat";
import { HomeSectionHead } from "./HomeSectionHead";
import { useSeen } from "./useSeen";

const PLACEHOLDER_HEIGHT = 360;

export type HomeFlowStatus = "disconnected" | "unavailable" | "pending" | "failed" | "ready";

function BundleLabel({ bundle }: { readonly bundle: FlowBundle }) {
  const textAnchor = bundle.side === "sell" ? "end" : "start";
  if (bundle.big) {
    return (
      <>
        <text className="home-flow-party" data-size="big" x={bundle.textX} y={bundle.textY - 10} textAnchor={textAnchor}>
          {bundle.label}
        </text>
        <text className="home-flow-value num" data-size="big" x={bundle.textX} y={bundle.textY + 30} textAnchor={textAnchor}>
          {bundle.valueText}
        </text>
      </>
    );
  }
  return (
    <text x={bundle.textX} y={bundle.textY + 5} textAnchor={textAnchor}>
      <tspan className="home-flow-party">{bundle.label}</tspan>
      <tspan className="home-flow-value num" dx={8}>
        {bundle.valueText}
      </tspan>
    </text>
  );
}

export function HomeMoneyFlow({
  markets,
  status,
  retry,
  animate,
}: {
  readonly markets: readonly FlowMarket[];
  readonly status: HomeFlowStatus;
  readonly retry: () => void;
  readonly animate: boolean;
}) {
  const figure = useRef<HTMLDivElement>(null);
  const { seen } = useSeen(figure);
  const ids = useId();
  const diagram = buildFlowDiagram(markets);
  const hasBundles = diagram.bundles.length > 0;
  const title = buildFlowTitle(markets[0]?.parties ?? []) ?? "투자자별 순매수";

  const body = (() => {
    if (status === "disconnected") return <EmptyState kind="none" title="시세에 연결되지 않았습니다" />;
    if (status === "unavailable") return <EmptyState kind="none" title="지금 연결에서는 수급을 볼 수 없습니다" />;
    if (hasBundles) {
      return (
        <svg
          viewBox={`0 0 ${FLOW_WIDTH} ${diagram.height}`}
          role="img"
          aria-label={`투자자별 순매수. ${diagram.bundles.map((bundle) => `${bundle.key.startsWith("kosdaq") ? "코스닥" : "코스피"} ${bundle.label} ${bundle.valueText}`).join(", ")}`}
        >
          <defs>
            <linearGradient id={`${ids}-sell`} gradientUnits="userSpaceOnUse" x1={FLOW_LEFT} x2={FLOW_MIDDLE}>
              <stop stopColor="var(--tile-down)" />
              <stop offset=".6" stopColor="var(--down)" />
              <stop offset="1" stopColor="var(--home-flow-mix)" />
            </linearGradient>
            <linearGradient id={`${ids}-buy`} gradientUnits="userSpaceOnUse" x1={FLOW_MIDDLE} x2={FLOW_RIGHT}>
              <stop stopColor="var(--home-flow-mix)" />
              <stop offset=".4" stopColor="var(--up)" />
              <stop offset="1" stopColor="var(--tile-up)" />
            </linearGradient>
          </defs>
          <g className="home-flow-sweep">
            {diagram.bundles.map((bundle) => (
              <path key={bundle.key} className="home-flow-lines" d={bundle.path} stroke={`url(#${ids}-${bundle.side})`} />
            ))}
          </g>
          {diagram.bundles.map((bundle) => (
            <g key={bundle.key} data-home-flow={bundle.key} data-side={bundle.side}>
              <BundleLabel bundle={bundle} />
            </g>
          ))}
          {diagram.captions.map((caption) => (
            <text
              key={caption.id}
              className="home-flow-market"
              data-size={caption.big ? "big" : undefined}
              x={FLOW_MIDDLE}
              y={caption.y}
              textAnchor="middle"
            >
              {caption.label}
            </text>
          ))}
        </svg>
      );
    }
    if (status === "pending") return <Skeleton label="수급을 불러오는 중" shape="chart" minHeight={PLACEHOLDER_HEIGHT} />;
    if (status === "failed") return <ErrorState message="수급을 받지 못했습니다" retry={retry} />;
    return <EmptyState kind="none" title="투자자별 순매수 자료가 없습니다" />;
  })();

  return (
    <section className="home-section" data-home-section="flow" aria-label="자금 흐름">
      <HomeSectionHead
        title={title}
        sub={hasBundles ? `왼쪽이 판 쪽, 오른쪽이 산 쪽입니다. 선 하나가 ${formatEok(diagram.unitEok)}원입니다.` : undefined}
        more={{ to: "/market", label: "시장 종합" }}
      />
      <div ref={figure} className="home-flow" data-drawn={!animate || (hasBundles && seen)}>
        {body}
      </div>
    </section>
  );
}
