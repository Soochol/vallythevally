import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { serverNow, useServerClock } from "../../api/serverClock";
import { direction, MINUS } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { isForeignBroker } from "../brokers/board";
import { kstDateOf } from "../brokers/history";
import { useBrokerDay } from "../brokers/useBrokerDay";
import { formatDayShort } from "../investors/columns";
import { useInvestorDays } from "../investors/useInvestorDays";
import { formatQuantity } from "../market-window/format";
import { buildBrokerMirrorRows } from "../phone-flow/investorBrokerModel";
import { Badge, EmptyState, ErrorState, MissingValue, PhoneTable, type PhoneTableColumn, Skeleton, TableValue } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import type { BrokerMirrorPair } from "../phone-flow/investorBrokerModel";
import { FLOW_WINDOW_MINUTES, type FlowAxis, type FlowCell, type FlowWindowMinutes } from "./flowModel";
import { useStockFlow } from "./useStockFlow";

const MAX_INVESTOR_ROWS = 20;
const SUMMED_INVESTOR_DAYS = 5;
const INVESTOR_KEYS = ["foreign", "institution", "individual"] as const;
const INVESTOR_LABEL = { foreign: "외국인", institution: "기관", individual: "개인" } as const;
const INVESTOR_WIDTH = 88;
const BROKER_QTY_WIDTH = 72;
const BROKER_BUY_WIDTH = 108;
const FLOW_WIDTH: Readonly<Record<FlowWindowMinutes, number>> = { 10: 96, 30: 104 };

function formatInvestorFlow(value: number, unit: "eok" | "shares"): string {
  if (!Number.isFinite(value)) return "—";
  if (unit === "eok") {
    const eok = value / 100;
    const sign = eok > 0 ? "+" : eok < 0 ? MINUS : "";
    const abs = Math.abs(eok);
    const digits = abs >= 100 ? 0 : 1;
    return `${sign}${abs.toFixed(digits)}`;
  }
  const rounded = Math.round(value);
  const sign = rounded > 0 ? "+" : rounded < 0 ? MINUS : "";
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
  const { axes, etfInflow, loading } = useStockFlow(code, liveActive);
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
        {loading ? <Skeleton label="수급 불러오는 중" shape="row" rows={5} /> : (
          <>
            <FlowTable axes={axes} />
            <EtfInflowLine text={etfInflow} />
          </>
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
          <InvestorTable rows={investors.rows} estimatedDays={investors.estimatedDays} unit={unit} />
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
          <BrokerTable rows={brokerRows} />
        )}
      </section>
    </div>
  );
}

function FlowValue({ cell }: { readonly cell: FlowCell }) {
  switch (cell.kind) {
    case "value":
      return <TableValue text={cell.text} direction={cell.direction} />;
    case "missing":
      return (
        <>
          <MissingValue />
          <span className="sr-only">{cell.reason}</span>
        </>
      );
  }
}

function FlowTable({ axes }: { readonly axes: readonly FlowAxis[] }) {
  return (
    <PhoneTable<FlowAxis>
      flow
      density="compact"
      ariaLabel="주체별 수급"
      rows={axes}
      getRowKey={(axis) => axis.key}
      rowData={(axis) => ({
        "data-flow-axis": axis.key,
        "data-axis-state": axis.cells[30].kind === "missing" ? "missing" : "available",
      })}
      columns={[
        { key: "name", label: "수급", render: (axis) => axis.label },
        ...FLOW_WINDOW_MINUTES.map((minutes) => ({
          key: String(minutes),
          label: `최근 ${minutes}분`,
          numeric: true,
          width: FLOW_WIDTH[minutes],
          render: (axis: FlowAxis) => <FlowValue cell={axis.cells[minutes]} />,
        })),
      ]}
    />
  );
}

function EtfInflowLine({ text }: { readonly text: string | null }) {
  return (
    <dl className="phone-stock-flow-etf" data-flow-axis="etf" data-axis-state={text === null ? "missing" : "available"}>
      <dt>담은 ETF (5일)</dt>
      <dd className="num">
        {text ?? (
          <>
            <MissingValue />
            <span className="sr-only">ETF 유출입 자료 없음</span>
          </>
        )}
      </dd>
    </dl>
  );
}

interface InvestorTableRow {
  readonly key: string;
  readonly label: string;
  readonly estimated: boolean;
  readonly total: boolean;
  readonly foreign: number;
  readonly institution: number;
  readonly individual: number;
}

function InvestorTable({
  rows,
  estimatedDays,
  unit,
}: {
  readonly rows: ReturnType<typeof useInvestorDays>["rows"];
  readonly estimatedDays: ReadonlySet<string>;
  readonly unit: "eok" | "shares";
}) {
  const days: InvestorTableRow[] = rows.slice(0, MAX_INVESTOR_ROWS).map((row) => ({
    key: row.day,
    label: formatDayShort(row.day),
    estimated: estimatedDays.has(row.day),
    total: false,
    foreign: row.foreign,
    institution: row.institution,
    individual: row.individual,
  }));
  const summed = days.slice(0, SUMMED_INVESTOR_DAYS);
  const sumOf = (key: (typeof INVESTOR_KEYS)[number]) => summed.reduce((sum, row) => sum + row[key], 0);
  const total: InvestorTableRow = {
    key: "total",
    label: `${summed.length}일 합계`,
    estimated: false,
    total: true,
    foreign: sumOf("foreign"),
    institution: sumOf("institution"),
    individual: sumOf("individual"),
  };
  return (
    <PhoneTable<InvestorTableRow>
      flow
      density="compact"
      ariaLabel="일별 투자자"
      rows={[...summed, total, ...days.slice(SUMMED_INVESTOR_DAYS)]}
      getRowKey={(row) => row.key}
      rowKind={(row) => (row.total ? "total" : undefined)}
      columns={[
        {
          key: "day",
          label: "날짜",
          render: (row) => (
            <span className="phone-stock-info-day num">
              <span>{row.label}</span>
              {row.estimated && <span className="phone-stock-est-badge">추정</span>}
            </span>
          ),
        },
        ...INVESTOR_KEYS.map((key): PhoneTableColumn<InvestorTableRow> => ({
          key,
          label: INVESTOR_LABEL[key],
          numeric: true,
          width: INVESTOR_WIDTH,
          render: (row) => <TableValue text={formatInvestorFlow(row[key], unit)} direction={direction(row[key])} />,
        })),
      ]}
    />
  );
}

function BrokerName({ name, end = false }: { readonly name: string | undefined; readonly end?: boolean }) {
  if (name === undefined) return <MissingValue />;
  const badge = isForeignBroker(name) && <Badge tone="neutral" size="xs">외</Badge>;
  return (
    <span className={end ? "phone-stock-broker-name phone-stock-broker-name-end" : "phone-stock-broker-name"}>
      {end && badge}
      <span className="phone-stock-broker-label">{name}</span>
      {!end && badge}
    </span>
  );
}

function BrokerTable({ rows }: { readonly rows: readonly BrokerMirrorPair[] }) {
  return (
    <PhoneTable<BrokerMirrorPair>
      flow
      density="compact"
      ariaLabel="거래원 상위 5"
      rows={rows}
      getRowKey={(row) => String(row.rank)}
      columns={[
        { key: "sell", label: "매도", render: (row) => <BrokerName name={row.sell?.name} /> },
        {
          key: "sellQty",
          label: "수량",
          numeric: true,
          width: BROKER_QTY_WIDTH,
          render: (row) => <TableValue text={row.sell === null ? null : formatQuantity(row.sell.qty)} direction="down" />,
        },
        {
          key: "buyQty",
          label: "수량",
          numeric: true,
          width: BROKER_QTY_WIDTH,
          render: (row) => <TableValue text={row.buy === null ? null : formatQuantity(row.buy.qty)} direction="up" />,
        },
        { key: "buy", label: "매수", width: BROKER_BUY_WIDTH, render: (row) => <BrokerName name={row.buy?.name} end /> },
      ]}
    />
  );
}
