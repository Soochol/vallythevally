import { useMemo, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { direction } from "../../lib/format";
import { whaleBook } from "../../stores/realtime";
import { buildWhaleRankingRows, type RankWhaleRow } from "../phone-rank/rankModel";
import { signedEok } from "../ranking/rankingFormat";
import { HomeStockRow } from "./HomeStockRow";

const subscribeWhaleBook = (onStoreChange: () => void) => whaleBook.subscribe(onStoreChange);
const readWhaleBook = () => whaleBook.getSnapshot();
const identityName = (code: SymbolCode): string => code;

const TONE_LABEL = { up: "매수 우위", down: "매도 우위", flat: "균형" } as const;

export function useHomeWhales(limit: number): readonly RankWhaleRow[] {
  const snapshot = useSyncExternalStore(subscribeWhaleBook, readWhaleBook, readWhaleBook);
  const base = useMemo(
    () => buildWhaleRankingRows(snapshot.events, snapshot.summaries, identityName).slice(0, limit),
    [snapshot.events, snapshot.summaries, limit],
  );
  const codes = useMemo<readonly SymbolCode[]>(() => base.map((row) => row.code), [base]);
  const infos = useSymbolInfos(codes);
  return useMemo<readonly RankWhaleRow[]>(() => {
    const names = new Map<SymbolCode, string>(infos.map((info) => [info.code, info.name]));
    return base.map((row) => ({ ...row, name: names.get(row.code) ?? row.code }));
  }, [base, infos]);
}

export function HomeWhaleList({ rows, onPick }: { readonly rows: readonly RankWhaleRow[]; readonly onPick: (row: RankWhaleRow) => void }) {
  return (
    <div className="home-list" data-home-ranking-list="whale">
      <h3 className="home-list-title">고래 체결</h3>
      <ol className="home-rows">
        {rows.map((row) => {
          const tone = direction(row.netWon);
          return (
            <li key={row.code}>
              <HomeStockRow
                code={row.code}
                name={row.name}
                detail={`매수 ${row.buyPct}%, ${row.totalCount.toLocaleString("ko-KR")}건`}
                value={signedEok(row.netWon)}
                onPick={() => onPick(row)}
              >
                <span className="home-row-rate" data-tone={tone}>
                  {TONE_LABEL[tone]}
                </span>
              </HomeStockRow>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
