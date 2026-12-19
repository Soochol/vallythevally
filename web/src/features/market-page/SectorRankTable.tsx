import { useMemo, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import type { MarketOverviewSectorFlow } from "../../api/generated/MarketOverviewSectorFlow";
import { useMarketSectors } from "../../session/marketOverview";
import { useOverviewOn } from "../status/marketFeed";
import { CardShell, EmptyNote, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { MarketColumns, MarketHead } from "./MarketColumns";
import { formatCount, formatEok, signedEok, signedRate, toneOf } from "./marketFormat";
import { rankSectors } from "./sectorPanelModel";

const EDGE_ROWS = 5;
const TABLE_SKELETON = { shape: "card", minHeight: "var(--mk-skeleton-rank)" } as const;

export interface RankWindow {
  head: readonly MarketOverviewSector[];
  hidden: number;
  tail: readonly MarketOverviewSector[];
}

export function rankWindowOf(ranked: readonly MarketOverviewSector[], expanded: boolean): RankWindow {
  if (expanded || ranked.length <= EDGE_ROWS * 2) return { head: ranked, hidden: 0, tail: [] };
  return { head: ranked.slice(0, EDGE_ROWS), hidden: ranked.length - EDGE_ROWS * 2, tail: ranked.slice(-EDGE_ROWS) };
}

const FLOW_COLUMNS = [
  { id: "foreign", label: "외국인", key: "foreignEok" },
  { id: "institution", label: "기관", key: "institutionEok" },
  { id: "individual", label: "개인", key: "individualEok" },
] as const;

function SectorRow({ sector, flow, onPick }: { sector: MarketOverviewSector; flow: MarketOverviewSectorFlow | undefined; onPick: (code: string) => void }) {
  return (
    <tr data-code={sector.code}>
      <th scope="row">
        <button type="button" className="mk-table-pick" onClick={() => onPick(sector.code)}>{sector.name}</button>
      </th>
      <td className="mk-num" data-tone={toneOf(sector.changeRate)}>{signedRate(sector.changeRate)}</td>
      <td className="mk-num">{formatEok(sector.tradeValueEok)}</td>
      {FLOW_COLUMNS.map(({ id, key }) => {
        const value = flow === undefined ? null : Number(flow[key]);
        return <td key={id} className="mk-num" data-tone={value === null ? undefined : toneOf(value)}>{value === null ? "—" : signedEok(value)}</td>;
      })}
    </tr>
  );
}

function MarketRankTable({ market, onPick, enabled }: { market: Market; onPick: (code: string) => void; enabled: boolean }) {
  const query = useMarketSectors(market, { enabled });
  const [expanded, setExpanded] = useState(false);
  const flows = query.data?.flows.status === "ok" ? query.data.flows.value : [];
  const flowByCode = useMemo(() => new Map(flows.map((flow) => [flow.code, flow])), [flows]);
  return (
    <>
      <MarketHead market={market} />
      <Loaded query={query} label="업종 순위" skeleton={TABLE_SKELETON}>
        {(card) => (
          <PartView part={card.sectors} onRetry={() => void query.refetch()}>
            {(sectors) => {
              const ranked = rankSectors(sectors).items;
              if (ranked.length === 0) return <EmptyNote>표시할 업종이 없습니다</EmptyNote>;
              const window = rankWindowOf(ranked, expanded);
              const row = (sector: MarketOverviewSector) => <SectorRow key={sector.code} sector={sector} flow={flowByCode.get(sector.code)} onPick={onPick} />;
              return (
                <table className="mk-table" aria-label={`${market === "kospi" ? "코스피" : "코스닥"} 업종 순위`} data-expanded={expanded}>
                  <thead>
                    <tr>
                      <th scope="col">업종 {formatCount(ranked.length)}개</th>
                      <th scope="col">등락률</th>
                      <th scope="col">거래대금</th>
                      {FLOW_COLUMNS.map(({ id, label }) => <th key={id} scope="col">{label}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {window.head.map(row)}
                    {window.hidden > 0 && (
                      <tr className="mk-table-more">
                        <td colSpan={6}>
                          <button type="button" onClick={() => setExpanded(true)}>가운데 {formatCount(window.hidden)}개 더 보기</button>
                        </td>
                      </tr>
                    )}
                    {window.tail.map(row)}
                  </tbody>
                </table>
              );
            }}
          </PartView>
        )}
      </Loaded>
    </>
  );
}

export function SectorRankTable({ onPick, enabled }: { onPick: (code: string) => void; enabled: boolean }) {
  const on = useOverviewOn("sectors");
  return (
    <CardShell title="업종 순위" card="sector-rank" basis="등락률순 · 순매수 억원">
      {!on ? <FeedUnavailable /> : <MarketColumns>{(market) => <MarketRankTable market={market} onPick={onPick} enabled={enabled} />}</MarketColumns>}
    </CardShell>
  );
}
