import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useSymbolInfos } from "../../api/queries";
import { isIndexCode } from "../../lib/symbol";
import { serverNow, useServerClock } from "../../api/serverClock";
import { isForeignBroker } from "../brokers/board";
import { kstDateOf } from "../brokers/history";
import { useBrokerDay, useBrokerMinuteBars } from "../brokers/useBrokerDay";
import { useInvestorDays } from "../investors/useInvestorDays";
import { formatQuantity, withSign } from "../market-window/format";
import { Badge, EmptyState, ErrorState, Skeleton } from "../phone-ui";
import {
  buildBrokerMirrorRows,
  computeBrokerForeignNet,
  computeForeignConsecutiveDays,
  pickPrimaryTransferEstimate,
} from "./investorBrokerModel";

export interface BrokersSectionProps {
  readonly active: boolean;
  readonly live: boolean;
  readonly symbol: SymbolCode;
  readonly onOpenStock: (symbol: SymbolCode) => void;
}

function formatSharesCompact(qty: number, signed = false): string {
  const abs = Math.abs(qty);
  const formatted = abs >= 1_000 ? `${(abs / 1_000).toFixed(1)}천` : formatQuantity(abs);
  return signed ? withSign(qty, formatted) : formatted;
}

export function BrokersSection({ active, live, symbol, onOpenStock }: BrokersSectionProps) {
  const validSymbol = !isIndexCode(symbol);
  const sessionEnabled = active && validSymbol;
  const pollActive = live && validSymbol;
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const today = useMemo(() => kstDateOf(serverNow(serverTimeOrigin)), [serverTimeOrigin]);

  const brokerDay = useBrokerDay(symbol, today, true, pollActive, true, true, sessionEnabled);
  const bars = useBrokerMinuteBars(symbol, today, true, pollActive, sessionEnabled);
  const investorDays = useInvestorDays(symbol, "eok", pollActive, pollActive);

  const symbolInfos = useSymbolInfos(validSymbol ? [symbol] : []);
  const symbolName = symbolInfos[0]?.name ?? symbol;

  const grid = brokerDay.state.grid;
  const latestSnapshot = grid.snapshots.at(-1) ?? null;

  const mirrorRows = useMemo(() => buildBrokerMirrorRows(latestSnapshot, 5), [latestSnapshot]);
  const foreignNet = useMemo(() => computeBrokerForeignNet(grid), [grid]);
  const foreignStreak = useMemo(
    () => computeForeignConsecutiveDays(investorDays.rows),
    [investorDays.rows],
  );
  const transferEstimate = useMemo(
    () => pickPrimaryTransferEstimate(grid.snapshots, grid.gapBefore, bars),
    [grid.snapshots, grid.gapBefore, bars],
  );

  const foreignTone = foreignNet === null || foreignNet === 0 ? "flat" : foreignNet > 0 ? "up" : "down";
  const streakTone = foreignStreak === null ? "flat" : foreignStreak.direction === "buy" ? "up" : "down";

  return (
    <div className="phone-flow-scroll" data-testid="flow-brokers-section" data-symbol={symbol}>
      <section className="phone-flow-card" aria-label="거래원 상위 매도 매수">
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>거래원 입체</span>
            <span className="phone-flow-sub">{validSymbol ? `${symbolName} · 상위 5` : "종목 선택 필요"}</span>
          </h2>
          {validSymbol && (
            <button
              type="button"
              className="btn phone-flow-all-btn"
              onClick={() => onOpenStock(symbol)}
            >
              종목 보기
            </button>
          )}
        </div>

        {!validSymbol ? (
          <EmptyState kind="none" title="개별 종목을 선택하면 거래원 입체가 보입니다" />
        ) : brokerDay.mode === "loading" ? (
          <Skeleton shape="row" rows={5} label="거래원 자료를 불러오는 중입니다" />
        ) : brokerDay.failed && mirrorRows.length === 0 ? (
          <ErrorState message="거래원 자료를 불러오지 못했습니다" retry={brokerDay.retry} />
        ) : mirrorRows.length === 0 ? (
          <EmptyState kind="waiting" title="거래원 스냅샷을 기다리는 중입니다" />
        ) : (
          <>
            <div className="phone-flow-mirror-head" aria-hidden="true">
              <span>매도 상위</span>
              <span>매수 상위</span>
            </div>
            <ul className="phone-flow-mirror-list" data-testid="flow-brokers-mirror">
              {mirrorRows.map((pair) => (
                <li key={pair.rank} className="phone-flow-mirror-row" data-rank={pair.rank}>
                  <span className="phone-flow-mirror-name" data-side="sell">
                    <span className="phone-flow-mirror-label">{pair.sell?.name ?? "—"}</span>
                    {pair.sell !== null && isForeignBroker(pair.sell.name) && (
                      <Badge tone="neutral" size="xs">외</Badge>
                    )}
                  </span>
                  <span className="phone-flow-mirror-track" data-side="sell" aria-hidden="true">
                    {pair.sell !== null && (
                      <span
                        className="phone-flow-mirror-fill"
                        data-side="sell"
                        style={{ width: `${pair.sellPct}%` }}
                      />
                    )}
                  </span>
                  <span className="phone-flow-mirror-track" data-side="buy" aria-hidden="true">
                    {pair.buy !== null && (
                      <span
                        className="phone-flow-mirror-fill"
                        data-side="buy"
                        style={{ width: `${pair.buyPct}%` }}
                      />
                    )}
                  </span>
                  <span className="phone-flow-mirror-name" data-side="buy">
                    {pair.buy !== null && isForeignBroker(pair.buy.name) && (
                      <Badge tone="neutral" size="xs">외</Badge>
                    )}
                    <span className="phone-flow-mirror-label">{pair.buy?.name ?? "—"}</span>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}

        <div className="phone-flow-kv3" data-testid="flow-brokers-kpis">
          <div className="phone-flow-kv" data-kpi="foreignNet">
            <span className="phone-flow-kv-val num" data-tone={foreignTone}>
              {foreignNet === null
                ? "—"
                : `${foreignNet > 0 ? "▲ " : foreignNet < 0 ? "▼ " : ""}${formatSharesCompact(foreignNet, true)}`}
            </span>
            <span className="phone-flow-kv-label">외국계 순매수</span>
          </div>
          <div className="phone-flow-kv" data-kpi="foreignStreak">
            <span className="phone-flow-kv-val num" data-tone={streakTone}>
              {foreignStreak === null
                ? "—"
                : `${foreignStreak.direction === "buy" ? "▲" : "▼"} ${foreignStreak.days}일`}
            </span>
            <span className="phone-flow-kv-label">연속</span>
          </div>
          <div className="phone-flow-kv" data-kpi="transfer">
            <span className="phone-flow-kv-val" data-tone="flat">
              {transferEstimate === null ? "—" : `${transferEstimate.src}→${transferEstimate.dst}`}
            </span>
            <span className="phone-flow-kv-label">이동 추정</span>
          </div>
        </div>
      </section>
    </div>
  );
}
