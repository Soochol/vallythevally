import { type PointerEvent, useMemo, useState } from "react";
import { useEtfPremiums } from "../../../api/etf";
import type { EtfPremiumRow } from "../../../api/generated/EtfPremiumRow";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import { dayText, plainWon, signedText, toneOf } from "./etfText";
import { PageBlock } from "./PageBlock";
import { inScope, NOTABLE_BPS, placePremiumDots, type PremiumScope, premiumText, premiumX } from "./premiumPlot";
import { TipRow, TipText, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";

const PLOT_HEIGHT = 380;
const AXIS_HEIGHT = 28;
const AXIS_BPS = [-200, -100, 0, 100, 200] as const;
const WIDE_BPS = 100;
const SHOWN_ROWS = 6;

const SCOPE_OPTIONS: readonly SegmentedOption<PremiumScope>[] = [
  { value: "all", label: "전체" },
  { value: "domestic", label: "국내" },
  { value: "abroad", label: "해외와 합성" },
];

const axisText = (bps: number): string => (bps === 0 ? "순자산가치" : `${signedText(bps / 100, 0)}% ${bps > 0 ? "비쌈" : "쌈"}`);
const toneOfPremium = (bps: number) => (Math.abs(bps) < NOTABLE_BPS ? "flat" : toneOf(bps));

function PremiumList({ title, rows, onOpenFund }: { title: string; rows: readonly EtfPremiumRow[]; onOpenFund: (code: string) => void }) {
  return (
    <div role="group" aria-label={title}>
      <h3 className="page-part-title">{title}</h3>
      {rows.length === 0 && <p className="eb-quiet">없습니다.</p>}
      {rows.map((row) => (
        <button key={row.code} type="button" className="eb-row" data-shape="premium" onClick={() => onOpenFund(row.code)}>
          <span className="eb-row-name">{row.name}</span>
          <span className="eb-row-value">{plainWon(row.marketCapWon)}</span>
          <span className="eb-row-value"><b data-tone={toneOf(row.premiumBps)}>{signedText(row.premiumBps / 100)}%</b></span>
        </button>
      ))}
    </div>
  );
}

export function PremiumSection({ pageWidth, onOpenFund }: { pageWidth: number; onOpenFund: (code: string) => void }) {
  const premiums = useEtfPremiums();
  const [scope, setScope] = useState<PremiumScope>("all");
  const { tip, showTip, hideTip } = usePointerTip();
  const { data } = premiums;
  const rows = useMemo(() => inScope(data?.rows ?? [], scope), [data, scope]);
  const byCode = useMemo(() => new Map(rows.map((row) => [row.code, row])), [rows]);
  const dots = useMemo(() => (pageWidth === 0 ? [] : placePremiumDots(rows, pageWidth, PLOT_HEIGHT)), [rows, pageWidth]);
  const dearest = rows.toSorted((a, b) => b.premiumBps - a.premiumBps);
  const wide = rows.filter((row) => Math.abs(row.premiumBps) >= WIDE_BPS).length;
  const follow = (event: PointerEvent) => {
    const row = byCode.get((event.target instanceof Element && event.target.getAttribute("data-code")) || "");
    if (row === undefined) hideTip();
    else showTip(event, row.code, () => (
      <>
        <TipTitle>{row.name}</TipTitle>
        <TipText>{premiumText(row.premiumBps)}</TipText>
        <TipRow name="종가">{row.closePrice.toLocaleString("ko-KR")}원</TipRow>
        <TipRow name="순자산가치">{Math.round(row.nav).toLocaleString("ko-KR")}원</TipRow>
        <TipRow name="시가총액">{plainWon(row.marketCapWon)}</TipRow>
      </>
    ));
  };
  return (
    <PageBlock
      name="비싸게 팔리는 ETF와 싸게 팔리는 ETF"
      headline={rows.length === 0 ? null : `시가총액 ${plainWon(data?.minMarketCapWon ?? 0)}이 넘는 ETF ${rows.length.toLocaleString("ko-KR")}개 가운데 ${wide}개가 순자산가치와 1% 넘게 벌어져 마감했습니다`}
      lead={data === undefined || data.date === null || rows.length === 0 ? undefined : `${dayText(data.date)} 종가로 셈했습니다. 해외 자산을 담은 ETF는 시차 때문에 벌어져 보일 수 있습니다.`}
      actions={<Segmented label="ETF가 담은 자산" mode="pressed" options={SCOPE_OPTIONS} value={scope} onChange={(next) => setScope(next)} />}
    >
      {premiums.isError && data === undefined ? (
        <ErrorState message="ETF 가격과 순자산가치를 받지 못했습니다" retry={() => void premiums.refetch()} />
      ) : data === undefined ? (
        <Skeleton label="ETF 가격과 순자산가치를 불러오는 중" shape="chart" minHeight={PLOT_HEIGHT} />
      ) : rows.length === 0 ? (
        <EmptyState kind="waiting" title="ETF 가격과 순자산가치 자료를 기다리는 중입니다" />
      ) : (
        <>
          <svg className="eb-premium" role="img" aria-label="ETF마다 가격이 순자산가치에서 벌어진 정도" width={pageWidth} height={PLOT_HEIGHT + AXIS_HEIGHT} onPointerMove={follow} onPointerLeave={hideTip}>
            {AXIS_BPS.map((bps) => (
              <g key={bps}>
                <path d={`M${premiumX(bps, pageWidth)} 0V${PLOT_HEIGHT}`} />
                <text x={premiumX(bps, pageWidth)} y={PLOT_HEIGHT + AXIS_HEIGHT - 8} textAnchor={bps === -200 ? "start" : bps === 200 ? "end" : "middle"}>{axisText(bps)}</text>
              </g>
            ))}
            {dots.map(({ row, x, y, radius }) => <circle key={row.code} data-code={row.code} data-tone={toneOfPremium(row.premiumBps)} cx={x} cy={PLOT_HEIGHT / 2 + y} r={radius} />)}
          </svg>
          <div className="eb-two">
            <PremiumList title="순자산가치보다 싼 ETF" rows={dearest.filter((row) => row.premiumBps < 0).slice(-SHOWN_ROWS).reverse()} onOpenFund={onOpenFund} />
            <PremiumList title="순자산가치보다 비싼 ETF" rows={dearest.filter((row) => row.premiumBps > 0).slice(0, SHOWN_ROWS)} onOpenFund={onOpenFund} />
          </div>
        </>
      )}
      {tip}
    </PageBlock>
  );
}
