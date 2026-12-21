import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { serverNow, useServerClock } from "../../api/serverClock";
import { direction } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { isForeignBroker } from "../brokers/board";
import { kstDateOf } from "../brokers/history";
import { useBrokerDay } from "../brokers/useBrokerDay";
import { useInvestorDays } from "../investors/useInvestorDays";
import { formatQuantity } from "../market-window/format";
import { buildBrokerMirrorRows } from "../phone-flow/investorBrokerModel";
import { Badge, DirectionBar, EmptyState, ErrorState, Skeleton } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import { TableHead } from "../ui/ColHead";
import { type FlowAxisState, STRIP_BUCKETS } from "./flowModel";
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

function formatShortDay(day: string): string {
  const parts = day.split("-");
  if (parts.length === 3) return `${parts[1]}/${parts[2]}`;
  return day;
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

  const summaryLead =
    model.availableCount === 5 && model.buyCount > model.sellCount
      ? `5축 가운데 ${model.buyCount}축이 매수`
      : model.availableCount === 5 && model.sellCount > model.buyCount
        ? `5축 가운데 ${model.sellCount}축이 매도`
        : `주체 ${model.totalCount} 중 ${model.availableCount} 확보 · 매수 ${model.buyCount} · 매도 ${model.sellCount}`;

  return (
    <div className="phone-stock-flow-scroll" data-testid="phone-stock-flow">
      <section className="phone-stock-flow-block" aria-label="5축 수급">
        {loading ? (
          <Skeleton label="수급 불러오는 중" shape="row" rows={5} />
        ) : (
          <>
            <div className="phone-stock-flow-summary" data-testid="phone-stock-flow-summary">
              <strong className="num text-b font-[600]">{summaryLead}</strong>
              <span className="text-xs text-text-3">최근 30분, 1분마다</span>
            </div>

            <ul className="phone-stock-flow-axes" aria-label="다섯 주체 수급">
              {model.axes.map((axis) => (
                <FlowAxisRow key={axis.key} axis={axis} />
              ))}
            </ul>

            <FlowStripCard axes={model.axes} availableCount={model.availableCount} />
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
                      <span>{formatShortDay(row.day)}</span>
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
  if (axis.kind === "missing") {
    return (
      <li
        data-flow-axis={axis.key}
        data-axis-state="missing"
        className="phone-stock-axis-compact phone-stock-axis-compact-missing"
      >
        <span className="phone-stock-axis-compact-label text-text-2">{axis.label}</span>
        <span className="text-xs text-text-3">{axis.reason}</span>
        <span className="num phone-stock-axis-compact-val text-text-3">—</span>
      </li>
    );
  }

  return (
    <li
      data-flow-axis={axis.key}
      data-axis-state="available"
      className="phone-stock-axis-compact"
    >
      <span className="phone-stock-axis-compact-label">{axis.label}</span>
      <DirectionBar
        value={axis.normalizedValue}
        maxAbs={1}
        width="100%"
        label={`${axis.label} ${axis.valueText}`}
        className="phone-stock-axis-dirbar"
      />
      <strong className={`num phone-stock-axis-compact-val ${DIR_CLASS[axis.direction]}`}>
        {axis.valueText}
      </strong>
    </li>
  );
}

function FlowStripCard({
  axes,
  availableCount,
}: {
  readonly axes: readonly FlowAxisState[];
  readonly availableCount: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const theme = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const width = Math.max(240, canvas.clientWidth || 300);
    const rowHeight = 14;
    const rowGap = 4;
    const height = axes.length * rowHeight + (axes.length - 1) * rowGap;
    const dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, width, height);

    const rootStyle = getComputedStyle(document.documentElement);
    const upColor = rootStyle.getPropertyValue("--up").trim() || "currentColor";
    const downColor = rootStyle.getPropertyValue("--down").trim() || "currentColor";
    const flatColor = rootStyle.getPropertyValue("--text-2").trim() || "currentColor";
    const lineColor = rootStyle.getPropertyValue("--line").trim() || "currentColor";
    const surfaceColor = rootStyle.getPropertyValue("--surface").trim() || "transparent";

    const cellGap = 2;
    const cellW = Math.max(2, (width - cellGap * (STRIP_BUCKETS - 1)) / STRIP_BUCKETS);

    axes.forEach((axis, rowIndex) => {
      const y = rowIndex * (rowHeight + rowGap);
      if (axis.kind === "missing") {
        context.fillStyle = surfaceColor;
        context.fillRect(0, y, width, rowHeight);
        context.strokeStyle = lineColor;
        context.lineWidth = 1;
        context.beginPath();
        for (let x = -rowHeight; x < width + rowHeight; x += 8) {
          context.moveTo(x, y + rowHeight);
          context.lineTo(x + rowHeight, y);
        }
        context.stroke();
        return;
      }

      for (let col = 0; col < STRIP_BUCKETS; col += 1) {
        const value = axis.strip[col] ?? null;
        const x = col * (cellW + cellGap);
        if (value === null) {
          context.globalAlpha = 0.25;
          context.fillStyle = flatColor;
          context.fillRect(x, y, cellW, rowHeight);
          continue;
        }
        if (Math.abs(value) < 0.05) {
          context.globalAlpha = 0.35;
          context.fillStyle = flatColor;
          context.fillRect(x, y, cellW, rowHeight);
          continue;
        }
        context.globalAlpha = 0.28 + Math.min(1, Math.abs(value)) * 0.72;
        context.fillStyle = value > 0 ? upColor : downColor;
        context.fillRect(x, y, cellW, rowHeight);
      }
      context.globalAlpha = 1;
    });
  }, [axes, theme]);

  return (
    <div className="phone-stock-strip-card" aria-label="최근 30분 주체별 띠">
      <div className="phone-stock-strip-body">
        <div className="phone-stock-strip-labels" aria-hidden="true">
          {axes.map((axis) => (
            <span key={axis.key} className="phone-stock-strip-label">
              <span>{axis.shortLabel}</span>
            </span>
          ))}
        </div>
        <canvas
          ref={canvasRef}
          role="img"
          data-testid="phone-stock-flow-strip"
          data-available-axes={availableCount}
          aria-label={`최근 30분 5주체 1분 띠, ${availableCount}개 주체 자료 확보`}
          className="phone-stock-strip-canvas"
        />
      </div>

      <div className="num phone-stock-strip-ticks">
        <span>30분 전</span>
        <span>15분 전</span>
        <span>지금</span>
      </div>
    </div>
  );
}
