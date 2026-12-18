import { useMemo } from "react";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useFundamentals } from "../../api/queries";
import { direction, formatPercent, formatPrice } from "../../lib/format";
import { isIndexCode } from "../../lib/symbol";
import { useInvestorDays } from "../investors/useInvestorDays";
import { EmptyState, PhoneTable, type PhoneTableColumn, Skeleton } from "../phone-ui";
import { useBeforeConnect } from "../status/beforeConnect";
import { BeforeConnectCard } from "../status/BeforeConnectCard";

const DIR_CLASS = { up: "text-up", down: "text-down", flat: "text-text-2" } as const;
const DIR_GLYPH = { up: "▲", down: "▼", flat: "" } as const;

function formatCapWon(won: number | null): string {
  if (won === null || !Number.isFinite(won)) return "—";
  const trillion = 1_000_000_000_000;
  const eok = 100_000_000;
  if (Math.abs(won) >= trillion) return `${(won / trillion).toFixed(1)}조`;
  return `${Math.round(won / eok).toLocaleString("ko-KR")}억`;
}

function formatRatio(value: number | null, suffix = ""): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}${suffix}`;
}

function formatRange52w(
  high52w: number | null,
  low52w: number | null,
  currentPrice: number | null,
): string {
  if (high52w === null || low52w === null || high52w <= low52w) return "—";
  if (currentPrice === null || !Number.isFinite(currentPrice)) {
    return `${formatPrice(low52w, false)} ~ ${formatPrice(high52w, false)}`;
  }
  const pct = Math.max(0, Math.min(100, Math.round(((currentPrice - low52w) / (high52w - low52w)) * 100)));
  return `하단 ${pct}%`;
}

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

export interface StockInfoSectionProps {
  readonly code: SymbolCode;
  readonly liveActive: boolean;
  readonly currentPrice: number | null;
}

export function StockInfoSection({
  code,
  liveActive,
  currentPrice,
}: StockInfoSectionProps) {
  const beforeConnect = useBeforeConnect();
  const isIndex = isIndexCode(code);

  if (isIndex) {
    return (
      <div className="phone-stock-section-empty">
        <EmptyState kind="none" title="지수는 재무와 일별 투자자 정보를 제공하지 않습니다" />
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

  return (
    <StockInfoContent
      code={code}
      liveActive={liveActive}
      currentPrice={currentPrice}
    />
  );
}

function StockInfoContent({
  code,
  liveActive,
  currentPrice,
}: StockInfoSectionProps) {
  const fundamentals = useFundamentals(code);
  const investors = useInvestorDays(code, "eok", true, liveActive);
  const unit: "eok" | "shares" = investors.effectiveViewUnit === "shares" ? "shares" : "eok";

  const columns = useMemo<readonly [PhoneTableColumn<InvestorDay>, ...PhoneTableColumn<InvestorDay>[]]>(
    () => [
      {
        key: "day",
        label: "일자",
        align: "left",
        render: (row) => (
          <span className="num phone-stock-info-day">
            <span>{formatShortDay(row.day)}</span>
            {investors.estimatedDays.has(row.day) && (
              <span className="phone-stock-est-badge">추정</span>
            )}
          </span>
        ),
      },
      {
        key: "close",
        label: "종가",
        numeric: true,
        render: (row) => <span>{formatPrice(row.closeWon, false)}</span>,
      },
      {
        key: "change",
        label: "등락률",
        numeric: true,
        render: (row) => {
          const pct = row.changeRateBp / 100;
          const dir = direction(pct);
          return (
            <span className={DIR_CLASS[dir]}>
              {DIR_GLYPH[dir] && <span aria-hidden="true">{DIR_GLYPH[dir]} </span>}
              {formatPercent(pct)}
            </span>
          );
        },
      },
      {
        key: "foreign",
        label: "외국인",
        numeric: true,
        render: (row) => <SignedInvestorCell value={row.foreign} unit={unit} />,
      },
      {
        key: "institution",
        label: "기관",
        numeric: true,
        render: (row) => <SignedInvestorCell value={row.institution} unit={unit} />,
      },
      {
        key: "individual",
        label: "개인",
        numeric: true,
        render: (row) => <SignedInvestorCell value={row.individual} unit={unit} />,
      },
      {
        key: "pension",
        label: "연기금",
        numeric: true,
        render: (row) => <SignedInvestorCell value={row.pensionFund} unit={unit} />,
      },
      {
        key: "finInv",
        label: "금융투자",
        numeric: true,
        render: (row) => <SignedInvestorCell value={row.financialInvestment} unit={unit} />,
      },
    ],
    [investors.estimatedDays, unit],
  );

  return (
    <div className="phone-stock-info-scroll" data-testid="phone-stock-info">
      <section className="phone-stock-info-block" aria-label="핵심 재무">
        <div className="phone-stock-info-head">
          <h3 className="text-s font-[600]">핵심 재무</h3>
        </div>
        {fundamentals.isPending && !fundamentals.data ? (
          <Skeleton label="핵심 재무 불러오는 중" shape="row" rows={3} />
        ) : (
          <FundamentalsGrid data={fundamentals.data} currentPrice={currentPrice} />
        )}
      </section>

      <section className="phone-stock-info-block" aria-label="일별 투자자">
        <div className="phone-stock-info-head">
          <h3 className="text-s font-[600]">일별 투자자</h3>
          <span className="text-xs text-text-3">{unit === "eok" ? "억 원" : "주"}</span>
        </div>
        <div className="phone-stock-investor-legend" aria-hidden="true">
          <span className="phone-stock-legend-item">
            <span className="phone-stock-axis-dot" style={{ background: "var(--series-1)" }} />
            외국인
          </span>
          <span className="phone-stock-legend-item">
            <span className="phone-stock-axis-dot" style={{ background: "var(--series-2)" }} />
            기관
          </span>
          <span className="phone-stock-legend-item">
            <span className="phone-stock-axis-dot" style={{ background: "var(--series-3)" }} />
            개인
          </span>
        </div>
        <PhoneTable
          columns={columns}
          rows={investors.rows.slice(0, 30)}
          getRowKey={(row) => row.day}
          density="compact"
          loading={investors.isPending}
          error={investors.isError ? "일별 투자자 자료를 받지 못했습니다" : null}
          onRetry={investors.refetch}
          emptyTitle="일별 투자자 자료가 없습니다"
          ariaLabel="일별 투자자"
        />
      </section>
    </div>
  );
}

function FundamentalsGrid({
  data,
  currentPrice,
}: {
  readonly data: Fundamentals | undefined;
  readonly currentPrice: number | null;
}) {
  const items: readonly { readonly label: string; readonly value: string }[] = [
    { label: "시가총액", value: formatCapWon(data?.marketCap ?? null) },
    { label: "외국인 보유", value: formatRatio(data?.foreignExhaustionRate ?? null, "%") },
    { label: "PER", value: formatRatio(data?.per ?? null, "배") },
    { label: "PBR", value: formatRatio(data?.pbr ?? null, "배") },
    { label: "ROE", value: formatRatio(data?.roe ?? null, "%") },
    { label: "52주 위치", value: formatRange52w(data?.high52w ?? null, data?.low52w ?? null, currentPrice) },
    { label: "EPS", value: data?.eps != null ? `${formatPrice(data.eps, false)}원` : "—" },
    { label: "BPS", value: data?.bps != null ? `${formatPrice(data.bps, false)}원` : "—" },
  ];

  return (
    <dl className="phone-stock-funda-grid" data-testid="phone-stock-fundamentals">
      {items.map((item) => (
        <div key={item.label} className="phone-stock-funda-cell">
          <dt className="text-xs text-text-3">{item.label}</dt>
          <dd className="num text-m font-[600] text-text">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function SignedInvestorCell({
  value,
  unit,
}: {
  readonly value: number;
  readonly unit: "eok" | "shares";
}) {
  const dir = direction(value);
  return (
    <span className={DIR_CLASS[dir]}>
      {DIR_GLYPH[dir] && <span aria-hidden="true">{DIR_GLYPH[dir]} </span>}
      {formatInvestorFlow(value, unit)}
    </span>
  );
}
