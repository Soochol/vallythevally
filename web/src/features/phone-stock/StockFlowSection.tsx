import { useId, useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { serverNow, useServerClock } from "../../api/serverClock";
import { direction } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { isForeignBroker } from "../brokers/board";
import { kstDateOf } from "../brokers/history";
import { useBrokerDay } from "../brokers/useBrokerDay";
import { formatDayShort } from "../investors/columns";
import { useInvestorDays } from "../investors/useInvestorDays";
import { formatQuantity } from "../market-window/format";
import { buildBrokerMirrorRows } from "../phone-flow/investorBrokerModel";
import { Badge, EmptyState, ErrorState, Skeleton } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import { TableHead } from "../ui/ColHead";
import type { FlowAxisState } from "./flowModel";
import { flowLeadOf, flowRidgesOf } from "./flowStory";
import { useStockFlow } from "./useStockFlow";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const MAX_INVESTOR_ROWS = 20;

function formatInvestorFlow(value: number, unit: "eok" | "shares"): string {
  if (!Number.isFinite(value)) return "—";
  if (unit === "eok") {
    const eok = value / 100;
    const sign = eok > 0 ? "+" : eok < 0 ? "-" : "";
    const abs = Math.abs(eok);
    const digits = abs >= 100 ? 0 : 1;
    return `${sign}${abs.toFixed(digits)}`;
  }
  const rounded = Math.round(value);
  const sign = rounded > 0 ? "+" : rounded < 0 ? "-" : "";
  return `${sign}${Math.abs(rounded).toLocaleString("ko-KR")}`;
}

export interface StockFlowSectionProps {
  readonly code: SymbolCode;
  readonly liveActive: boolean;
}

export function StockFlowSection({ code, liveActive }: StockFlowSectionProps) {
  const beforeConnect = useBeforeConnect();
  const isIndex = isIndexCode(code);

  if (isIndex) {
    return (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title="지수는 종목 수급을 제공하지 않습니다" />
      </div>
    );
  }

  if (beforeConnect !== null) {
    return (
      <div className="phone-stock-section-empty">
        <BeforeConnectCard notice={beforeConnect} />
      </div>
    );
  }

  return <StockFlowContent code={code} liveActive={liveActive} />;
}

function StockFlowContent({ code, liveActive }: StockFlowSectionProps) {
  const { model, loading } = useStockFlow(code, liveActive);
  const serverTimeOrigin = useServerClock((state) => state.serverTimeOrigin);
  const today = useMemo(() => kstDateOf(serverNow(serverTimeOrigin)), [serverTimeOrigin]);
  const brokerDay = useBrokerDay(code, today, true, liveActive, true, true, liveActive);
  const investors = useInvestorDays(code, "eok", true, liveActive);
  const unit: "eok" | "shares" = investors.effectiveViewUnit === "shares" ? "shares" : "eok";

  const latestBrokerSnapshot = brokerDay.state.grid.snapshots.at(-1) ?? null;
  const brokerRows = useMemo(
    () => buildBrokerMirrorRows(latestBrokerSnapshot, 5),
    [latestBrokerSnapshot],
  );

  return (
    <div className="phone-stock-flow-scroll" data-testid="phone-stock-flow">
      <section className="phone-stock-flow-block" aria-label="5축 수급">
        {loading ? (
          <Skeleton label="수급 불러오는 중" shape="row" rows={5} />
        ) : (
          <>
            <h2 className="phone-lead" data-testid="phone-stock-flow-summary">{flowLeadOf(model)}</h2>

            <ul className="phone-stock-flow-axes" aria-label="다섯 주체 수급">
              {model.axes.map((axis) => (
                <FlowAxisRow key={axis.key} axis={axis} />
              ))}
            </ul>

            <div className="num phone-stock-flow-ticks">
              <span>30분 전</span>
              <span>지금</span>
            </div>
          </>
        )}
      </section>

      <section
        className="phone-stock-flow-block"
        data-testid="phone-stock-flow-brokers"
        aria-label="거래원"
      >
        <div className="phone-stock-subhead">
          <h3 className="text-m font-[600]">거래원</h3>
          <span className="text-xs text-text-3">오늘 상위 5</span>
        </div>

        {brokerDay.mode === "loading" ? (
          <Skeleton shape="row" rows={3} label="거래원 자료를 불러오는 중입니다" />
        ) : brokerDay.failed && brokerRows.length === 0 ? (
          <ErrorState message="거래원 자료를 불러오지 못했습니다" retry={brokerDay.retry} />
        ) : brokerRows.length === 0 ? (
          <EmptyState kind="waiting" title="거래원 스냅샷을 기다리는 중입니다" />
        ) : (
          <table className="phone-stock-simple-table num" aria-label="거래원 상위 5">
            <TableHead data-surface="phone">
              <tr>
                <th scope="col" className="text-left">매도</th>
                <th scope="col" className="text-right">수량</th>
                <th scope="col" className="text-right">수량</th>
                <th scope="col" className="text-right">매수</th>
              </tr>
            </TableHead>
            <tbody>
              {brokerRows.map((pair) => (
                <tr key={pair.rank}>
                  <td className="text-left">
                    <span className="phone-stock-broker-name">
                      <span>{pair.sell?.name ?? "—"}</span>
                      {pair.sell !== null && isForeignBroker(pair.sell.name) && (
                        <Badge tone="neutral" size="xs">외</Badge>
                      )}
                    </span>
                  </td>
                  <td className="text-right text-down">
                    {pair.sell !== null ? formatQuantity(pair.sell.qty) : "—"}
                  </td>
                  <td className="text-right text-up">
                    {pair.buy !== null ? formatQuantity(pair.buy.qty) : "—"}
                  </td>
                  <td className="text-right">
                    <span className="phone-stock-broker-name phone-stock-broker-name-end">
                      {pair.buy !== null && isForeignBroker(pair.buy.name) && (
                        <Badge tone="neutral" size="xs">외</Badge>
                      )}
                      <span>{pair.buy?.name ?? "—"}</span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section
        className="phone-stock-flow-block"
        data-testid="phone-stock-flow-investors"
        aria-label="일별 투자자"
      >
        <div className="phone-stock-subhead">
          <h3 className="text-m font-[600]">일별 투자자</h3>
          <span className="text-xs text-text-3">{unit === "eok" ? "억 원" : "주"}</span>
        </div>

        {investors.isPending ? (
          <Skeleton shape="row" rows={4} label="일별 투자자 불러오는 중" />
        ) : investors.isError ? (
          <ErrorState message="일별 투자자 자료를 받지 못했습니다" retry={investors.refetch} />
        ) : investors.rows.length === 0 ? (
          <EmptyState kind="none" title="일별 투자자 자료가 없습니다" />
        ) : (
          <table className="phone-stock-simple-table num" aria-label="일별 투자자">
            <TableHead data-surface="phone">
              <tr>
                <th scope="col" className="text-left">날짜</th>
                <th scope="col" className="text-right">외국인</th>
                <th scope="col" className="text-right">기관</th>
                <th scope="col" className="text-right">개인</th>
              </tr>
            </TableHead>
            <tbody>
              {investors.rows.slice(0, MAX_INVESTOR_ROWS).map((row) => (
                <tr key={row.day}>
                  <td className="text-left text-text-2">
                    <span className="phone-stock-info-day">
                      <span>{formatDayShort(row.day)}</span>
                      {investors.estimatedDays.has(row.day) && (
                        <span className="phone-stock-est-badge">추정</span>
                      )}
                    </span>
                  </td>
                  <td className={`text-right ${DIR_CLASS[direction(row.foreign)]}`}>
                    {formatInvestorFlow(row.foreign, unit)}
                  </td>
                  <td className={`text-right ${DIR_CLASS[direction(row.institution)]}`}>
                    {formatInvestorFlow(row.institution, unit)}
                  </td>
                  <td className={`text-right ${DIR_CLASS[direction(row.individual)]}`}>
                    {formatInvestorFlow(row.individual, unit)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}

function FlowAxisRow({ axis }: { readonly axis: FlowAxisState }) {
  const available = axis.kind !== "missing";
  return (
    <li data-flow-axis={axis.key} data-axis-state={available ? "available" : "missing"} className="phone-stock-flow-axis">
      <span className="phone-stock-flow-axis-label">{axis.label}</span>
      {available ? (
        <strong className={`num phone-stock-flow-axis-value ${DIR_CLASS[axis.direction]}`}>{axis.valueText}</strong>
      ) : (
        <span className="phone-stock-flow-axis-reason">{axis.reason}</span>
      )}
      {available && <FlowRidge axisKey={axis.key} strip={axis.strip} />}
    </li>
  );
}

function FlowRidge({ axisKey, strip }: { readonly axisKey: string; readonly strip: readonly (number | null)[] }) {
  const id = useId();
  const ridges = flowRidgesOf(strip);
  return (
    <svg className="phone-stock-flow-ridge" data-flow-ridge={axisKey} viewBox={`0 0 ${strip.length - 1} 2`} preserveAspectRatio="none" aria-hidden="true">
      {(["up", "down"] as const).map((side) => (
        <g key={side} data-side={side}>
          <linearGradient id={`${id}-${side}`} gradientUnits="userSpaceOnUse" x1="0" x2={strip.length - 1} y1="0" y2="0">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.12" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0.9" />
          </linearGradient>
          <path d={ridges[side]} fill={`url(#${id}-${side})`} />
        </g>
      ))}
    </svg>
  );
}
