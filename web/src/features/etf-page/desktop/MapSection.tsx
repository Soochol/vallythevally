import { useMemo, useState } from "react";
import { useEtfMap } from "../../../api/etf";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import type { EtfMapFund } from "../../../api/generated/EtfMapFund";
import { needsStrongInk, rateFill } from "../../../lib/heat/colors";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Field } from "../../ui/Field";
import { plainWon, signedText, toneOf, weightText } from "./etfText";
import { labelSize, planMap, SHOWN_OVERLAP_BPS, shortFundName } from "./fundMap";
import { searchFunds } from "./fundSearch";
import { PageBlock } from "./PageBlock";
import { type DayRates, useDayRates } from "./useDayRates";
import { TipRow, TipText, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";
import { useStockHolders } from "./useStockHolders";
import { object, partner } from "../../../lib/josa";

const COLOR_RANGE = 3;
const MAP_SKELETON_HEIGHT = 560;
const NAMED_NEIGHBORS = 2;
const MOST_SMALLER_SHOWN = 20;

interface MapFocus {
  readonly title: string;
  readonly valueOf: ReadonlyMap<string, string>;
}

function overlapFocus(fund: EtfMapFund): MapFocus {
  const near = fund.neighbors.filter((neighbor) => neighbor.overlapBps >= SHOWN_OVERLAP_BPS);
  return {
    title: near.length === 0 ? `${partner(fund.name)} 25% 넘게 겹치는 ETF가 없습니다` : `${partner(fund.name)} 가장 많이 겹치는 ETF`,
    valueOf: new Map([[fund.code, ""], ...near.map((neighbor) => [neighbor.code, `${weightText(neighbor.overlapBps)}%`] as const)]),
  };
}

function MapTip({ fund, names, rates }: { fund: EtfMapFund; names: ReadonlyMap<string, string>; rates: DayRates }) {
  const rate = rates.rates.get(fund.code);
  return (
    <>
      <TipTitle>{fund.name}</TipTitle>
      {rate !== undefined && <TipRow name={rates.dayName} tone={toneOf(rate)}>{signedText(rate)}%</TipRow>}
      {fund.marketCapWon !== null && <TipRow name="시가총액">{plainWon(fund.marketCapWon)}</TipRow>}
      {fund.neighbors.slice(0, NAMED_NEIGHBORS).map(({ code, overlapBps }) => <TipText key={code}>{partner(names.get(code) ?? code)} {weightText(overlapBps)}% 겹침</TipText>)}
    </>
  );
}

export function MapSection({ pageWidth, funds, onOpenFund }: { pageWidth: number; funds: readonly EtfFundSummary[]; onOpenFund: (code: string) => void }) {
  const map = useEtfMap();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  const { data } = map;
  const plan = useMemo(() => (data === undefined ? null : planMap(data, pageWidth)), [data, pageWidth]);
  const names = useMemo(() => new Map((data?.funds ?? []).map((fund) => [fund.code, fund.name])), [data]);
  const pickedFund = data?.funds.find((fund) => fund.code === picked) ?? null;
  const wanted = query.trim();
  const named = useMemo(() => (wanted === "" ? [] : searchFunds(funds, wanted)), [funds, wanted]);
  const holders = useStockHolders(wanted !== "" && named.length === 0 ? wanted : null);

  const focus = ((): MapFocus | null => {
    if (pickedFund !== null) return overlapFocus(pickedFund);
    if (wanted === "") return null;
    if (named.length > 0) return { title: `이름이 맞는 ETF ${named.length}개`, valueOf: new Map(named.map((fund) => [fund.code, ""])) };
    if (holders.waiting) return null;
    if (holders.failed) return { title: "종목으로 ETF를 찾지 못했습니다", valueOf: new Map() };
    if (holders.stock === null || holders.heldBps === null) return { title: "맞는 ETF나 종목이 없습니다", valueOf: new Map() };
    const held = [...holders.heldBps];
    return { title: held.length === 0 ? `${object(holders.stock.name)} 담고 있는 ETF가 없습니다` : `${object(holders.stock.name)} 담고 있는 ETF ${held.length}개`, valueOf: new Map(held.map(([code, bps]) => [code, `${weightText(bps)}%`])) };
  })();

  const isMatched = ({ code }: EtfMapFund) => focus?.valueOf.has(code) ?? false;
  const smaller = data?.funds.filter((fund) => !fund.largest) ?? [];
  const crowded = smaller.filter(isMatched).length > MOST_SMALLER_SHOWN;
  const circles = plan?.circles.filter(({ fund }) => fund.largest || fund.code === picked || (isMatched(fund) && !crowded)) ?? [];
  const largestRates = useDayRates(useMemo(() => (data?.funds ?? []).filter((fund) => fund.largest).map((fund) => fund.code), [data]));
  const smallerRates = useDayRates(circles.filter(({ fund }) => !fund.largest).map(({ fund }) => fund.code));
  const rates: DayRates = { ...largestRates, rates: new Map([...largestRates.rates, ...smallerRates.rates]) };
  const largestText = `${data?.funds.some((fund) => fund.marketCapWon !== null) ? "시가총액이 큰" : "ETF"} ${(data?.funds.length ?? 0) - smaller.length}개`;
  const lead = smaller.length === 0 ? undefined : crowded ? `찾은 ETF가 많아 ${largestText} 안에서만 보여 줍니다. 모두 보려면 ETF 찾기에서 찾으세요.` : `${largestText}를 보여 줍니다. 나머지 ${smaller.length}개는 찾으면 나옵니다.`;

  return (
    <PageBlock
      name="ETF 지도"
      headline={focus?.title ?? "많이 겹치는 ETF끼리 가까이 있습니다"}
      lead={lead}
      actions={
        <div className="eb-tools">
          <Field className="eb-search" type="search" label="지도에서 찾을 ETF나 종목" placeholder="ETF나 종목 이름" value={query} autoComplete="off" onChange={(event) => {
            setPicked(null);
            setQuery(event.target.value);
          }} />
          <button type="button" className="btn" disabled={pickedFund === null} onClick={() => pickedFund !== null && onOpenFund(pickedFund.code)}>이 ETF 열기</button>
        </div>
      }
    >
      {map.isError && data === undefined ? (
        <ErrorState message="ETF 지도를 받지 못했습니다" retry={() => void map.refetch()} />
      ) : data === undefined ? (
        <Skeleton label="ETF 지도를 불러오는 중" shape="chart" minHeight={MAP_SKELETON_HEIGHT} />
      ) : data.funds.length === 0 ? (
        <EmptyState kind="waiting" title="지도에 놓을 ETF 구성을 기다리는 중입니다" />
      ) : plan !== null && (
        <div className="eb-fund-map" role="group" aria-label="겹치는 구성으로 놓은 ETF" style={{ height: plan.height }}>
          {circles.map(({ fund, left, top, radius }) => {
            const rate = rates.rates.get(fund.code) ?? 0;
            const value = focus?.valueOf.get(fund.code);
            const name = shortFundName(fund.name);
            const label = value !== undefined && value !== "" ? value : name;
            const size = labelSize(label, radius);
            return (
              <button
                key={fund.code}
                type="button"
                className="eb-circle"
                data-code={fund.code}
                data-strong={needsStrongInk(rate, COLOR_RANGE)}
                data-lit={focus === null ? undefined : value !== undefined}
                aria-pressed={fund.code === picked}
                aria-label={value === undefined || value === "" ? fund.name : `${fund.name} ${value}`}
                style={{ left: left - radius, top: top - radius, width: radius * 2, height: radius * 2, background: rateFill(rate, COLOR_RANGE), fontSize: size ?? undefined }}
                onClick={() => setPicked((current) => (current === fund.code ? null : fund.code))}
                onPointerMove={(event) => showTip(event, `${fund.code}/${rate}`, () => <MapTip fund={fund} names={names} rates={rates} />)}
                onPointerLeave={hideTip}
              >
                {size !== null && label}
              </button>
            );
          })}
        </div>
      )}
      {tip}
    </PageBlock>
  );
}
