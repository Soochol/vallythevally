import { useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { reducesMotion } from "../../lib/motion";
import { useElementSize } from "../heatmap-page/useElementSize";
import { formatCount } from "../market-page/marketFormat";
import { EmptyState, ErrorState } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { HomeSwarm } from "./HomeSwarm";
import type { HomeStocks, HomeSwarmState } from "./useHomeStocks";
import { useSeen } from "./useSeen";

const TOP_ROOM_PX = 8;

function SwarmNotice({ state }: { readonly state: Exclude<HomeSwarmState, { kind: "ready" }> }) {
  switch (state.kind) {
    case "loading":
      return <EmptyState kind="waiting" title="종목 시세를 불러오는 중입니다" />;
    case "failed":
      return <ErrorState message="종목 시세를 받지 못했습니다" retry={state.retry} />;
    case "empty":
      return <EmptyState kind="none" title="표시할 종목이 없습니다" />;
  }
}

export function HomeSwarmPanel({ stocks, litCode }: { readonly stocks: HomeStocks; readonly litCode: SymbolCode | null }) {
  const ref = useRef<HTMLDivElement>(null);
  const { seen } = useSeen(ref);
  const size = useElementSize(ref);
  const [animate] = useState(() => !reducesMotion());
  const [replays, setReplays] = useState(0);
  const sendSymbol = useSendSymbol();
  const { swarm, byCode } = stocks;

  return (
    <div className="home-swarm-panel" data-testid="home-swarm">
      <div ref={ref} className="home-swarm-stage" data-opens-chart="press">
        {swarm.kind !== "ready" ? (
          <SwarmNotice state={swarm} />
        ) : (
          seen && (
            <HomeSwarm
              stocks={swarm.stocks}
              width={size.w}
              height={size.h}
              top={TOP_ROOM_PX}
              animate={animate}
              replays={replays}
              litCode={litCode !== null && byCode.has(litCode) ? litCode : null}
              onPick={(stock) => sendSymbol({ code: stock.code, name: stock.name })}
            />
          )
        )}
      </div>
      {swarm.kind === "ready" && (
        <div className="home-swarm-foot">
          <span>순위와 테마에 든 {formatCount(swarm.stocks.length)}종목</span>
          {animate && (
            <button type="button" className="home-replay" onClick={() => setReplays((count) => count + 1)}>
              어제 종가부터 다시 보기
            </button>
          )}
        </div>
      )}
    </div>
  );
}
