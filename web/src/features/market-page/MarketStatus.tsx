import type { Market } from "../../api/generated/Market";
import { useMarketIndex } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { breadthShares, formatOptionalCount } from "./breadth";
import type { FlowFigures } from "./flowFigures";
import { formatEok, signedEok, toneOf } from "./marketFormat";

const MISSING = "—";

function Stat({ id, label, value, tone }: { id: string; label: string; value: string; tone?: "up" | "down" | "flat" }) {
  return (
    <div data-stat={id}>
      <small>{label}</small>
      <b className="mk-num" data-tone={tone}>{value}</b>
    </div>
  );
}

function FlowStat({ id, label, value }: { id: string; label: string; value: number | null }) {
  return value === null ? <Stat id={id} label={label} value={MISSING} /> : <Stat id={id} label={label} value={signedEok(Math.round(value))} tone={toneOf(value)} />;
}

export function MarketStatus({ market, figures, enabled }: { market: Market; figures: FlowFigures | null; enabled: boolean }) {
  const indexOn = useOverviewOn("index");
  const part = useMarketIndex(market, { enabled: enabled && indexOn }).data?.index;
  const index = part?.status === "ok" ? part.value : null;
  const breadth = index?.breadth ?? null;
  const shares = breadth === null ? null : breadthShares(breadth);
  const figure = (key: keyof FlowFigures) => figures?.[key] ?? null;
  return (
    <aside className="mk-status" aria-label="시장 현황" data-testid="market-status">
      <h3>시장 현황</h3>
      <div className="mk-st3">
        <Stat id="rising" label="상승" value={formatOptionalCount(breadth?.rising ?? null)} tone="up" />
        <Stat id="flat" label="보합" value={formatOptionalCount(breadth?.flat ?? null)} />
        <Stat id="falling" label="하락" value={formatOptionalCount(breadth?.falling ?? null)} tone="down" />
      </div>
      <div className="mk-breadth-ratio" role="img" aria-label="상승 보합 하락 비율">
        {shares !== null && (
          <>
            <i data-side="up" style={{ width: `${shares.up}%` }} />
            <i data-side="flat" style={{ width: `${shares.flat}%` }} />
            <i data-side="down" style={{ width: `${shares.down}%` }} />
          </>
        )}
      </div>
      <div className="mk-st3">
        <FlowStat id="foreign" label="외국인" value={figure("foreign")} />
        <FlowStat id="institution" label="기관계" value={figure("institution")} />
        <FlowStat id="individual" label="개인" value={figure("individual")} />
      </div>
      <div className="mk-st3">
        <FlowStat id="program" label="프로그램" value={figure("program")} />
        <FlowStat id="futuresForeign" label="선물 외국인" value={figure("futuresForeign")} />
        <FlowStat id="futuresInstitution" label="선물 기관" value={figure("futuresInstitution")} />
      </div>
      <div className="mk-st3">
        <Stat id="tradeValue" label="거래대금" value={index === null ? MISSING : formatEok(index.tradeValueEok)} />
        <Stat id="upperLimit" label="상한가" value={formatOptionalCount(breadth?.upperLimit ?? null)} tone="up" />
        <Stat id="lowerLimit" label="하한가" value={formatOptionalCount(breadth?.lowerLimit ?? null)} tone="down" />
      </div>
    </aside>
  );
}
