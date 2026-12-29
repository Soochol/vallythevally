import { type CSSProperties, type PointerEvent, useMemo } from "react";
import { useEtfFlows } from "../../../api/etf";
import type { EtfFlowRankRow } from "../../../api/generated/EtfFlowRankRow";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import { DailyFlow } from "./DailyFlow";
import type { FlowWindow } from "./desktopUrl";
import { dayText, plainWon, signedWon, toneOf } from "./etfText";
import { dailyFlowGroupsOf, type FlowGroup, flowGroupsOf, flowHeadline, flowSegments, SUMMED_DAYS } from "./flowGroups";
import { PageBlock } from "./PageBlock";
import { TipRow, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";
import { subject } from "../../../lib/josa";

const MIN_COLLECTED_DAYS = 2;
const EVERY_FUND = 1_000;
const GROUP_NAME_WIDTH = 172;
const MIN_TEXT_WIDTH = 74;
const MIN_REST_TEXT_WIDTH = 90;
const FLOW_SKELETON_HEIGHT = 500;
const NO_DATES: readonly string[] = [];

const WINDOW_OPTIONS: readonly SegmentedOption<FlowWindow>[] = [
  { value: "daily", label: "날마다" },
  { value: "1", label: "1일" },
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
];

type FlowSide = "in" | "out";
const FLOW_WORD: Readonly<Record<FlowSide, string>> = { in: "들어온 돈", out: "나간 돈" };

function FlowHalf({ rows, side, widthPerWon, onOpenFund }: { rows: readonly EtfFlowRankRow[]; side: FlowSide; widthPerWon: number; onOpenFund: (code: string) => void }) {
  const { shown, restWon, restWidth } = flowSegments(rows, widthPerWon);
  const { tip, showTip, hideTip } = usePointerTip();
  const describe = (name: string, won: number) => <><TipTitle>{name}</TipTitle><TipRow name={FLOW_WORD[side]}>{plainWon(won)}</TipRow></>;
  return (
    <div className="eb-flow-half" data-side={side}>
      {shown.map(({ row, width }) => {
        const shared = {
          className: "eb-flow-segment",
          style: { width },
          "aria-label": `${row.name}, ${FLOW_WORD[side]} ${plainWon(row.netFlowWon)}`,
          onPointerMove: (event: PointerEvent) => showTip(event, row.code, () => describe(row.name, row.netFlowWon)),
          onPointerLeave: hideTip,
        };
        const text = width >= MIN_TEXT_WIDTH && <><b>{row.name}</b><span>{plainWon(row.netFlowWon)}</span></>;
        return row.inCatalog
          ? <button key={row.code} type="button" {...shared} onClick={() => onOpenFund(row.code)}>{text}</button>
          : <div key={row.code} role="img" {...shared}>{text}</div>;
      })}
      {restWidth > 0 && (
        <div
          className="eb-flow-segment"
          role="img"
          data-rest="true"
          style={{ width: restWidth }}
          aria-label={`그 밖의 ETF, ${FLOW_WORD[side]} ${plainWon(restWon)}`}
          onPointerMove={(event) => showTip(event, "rest", () => describe("그 밖의 ETF", restWon))}
          onPointerLeave={hideTip}
        >
          {restWidth >= MIN_REST_TEXT_WIDTH && <><b>그 밖</b><span>{plainWon(restWon)}</span></>}
        </div>
      )}
      {tip}
    </div>
  );
}

function FlowRows({ groups, width, onOpenFund }: { groups: readonly FlowGroup[]; width: number; onOpenFund: (code: string) => void }) {
  const largest = Math.max(1, ...groups.map((group) => Math.max(group.inflowWon, group.outflowWon)));
  const widthPerWon = Math.max(0, (width - GROUP_NAME_WIDTH) / 2) / largest;
  return (
    <div className="eb-flow" style={{ "--eb-flow-name": `${GROUP_NAME_WIDTH}px` } as CSSProperties}>
      <div className="eb-flow-heads" aria-hidden="true"><span>나간 돈</span><span /><span>들어온 돈</span></div>
      {width > 0 && groups.map((group) => (
        <div key={group.name} className="eb-flow-group" role="group" aria-label={`${group.name}, 순유입 ${signedWon(group.netWon)}`}>
          <FlowHalf rows={group.outflows} side="out" widthPerWon={widthPerWon} onOpenFund={onOpenFund} />
          <div className="eb-flow-name"><b>{group.name}</b><span data-tone={toneOf(group.netWon)}>{signedWon(group.netWon)}</span></div>
          <FlowHalf rows={group.inflows} side="in" widthPerWon={widthPerWon} onOpenFund={onOpenFund} />
        </div>
      ))}
    </div>
  );
}

export function FlowSection({ pageWidth, window, holdingsDate, startHere, onWindow, onOpenFund }: { pageWidth: number; window: FlowWindow; holdingsDate: string | null; startHere: boolean; onWindow: (next: FlowWindow) => void; onOpenFund: (code: string) => void }) {
  const daily = window === "daily";
  const days = window === "1" ? 1 : window === "20" ? 20 : SUMMED_DAYS;
  const flows = useEtfFlows(days, "all", "all", "amount", EVERY_FUND);
  const dates = flows.data?.dailyDates ?? NO_DATES;
  const groups = useMemo(() => flowGroupsOf(flows.data?.rows ?? []), [flows.data]);
  const dailyGroups = useMemo(() => dailyFlowGroupsOf(flows.data?.rows ?? [], dates.length), [flows.data, dates]);
  const ready = flows.data !== undefined;
  const status = flows.data?.status;
  const tooFewDays = status !== undefined && status.collectedDays < MIN_COLLECTED_DAYS;
  const comparedDays = status === undefined ? days : Math.min(days, Math.max(1, status.collectedDays - 1));
  const failed = !ready && flows.isError;

  const lead = (() => {
    const ranking = flows.data;
    if (!ready || ranking === undefined || ranking.toDate === null || tooFewDays) return undefined;
    const { totalEtfCount, inflowTotalWon, outflowTotalWon } = ranking.summary;
    const span = ranking.fromDate === null || ranking.fromDate === ranking.toDate ? dayText(ranking.toDate) : `${dayText(ranking.fromDate)}부터 ${dayText(ranking.toDate)}까지`;
    const late = holdingsDate !== null && ranking.toDate < holdingsDate ? ` 자금 자료는 ${dayText(ranking.toDate)}까지만 있어 구성 자료보다 늦습니다.` : "";
    return `ETF ${totalEtfCount.toLocaleString("ko-KR")}개를 모두 더하면 ${subject(plainWon(inflowTotalWon))} 들어오고 ${subject(plainWon(outflowTotalWon))} 나갔습니다. ${span}의 자료입니다.${late}`;
  })();

  return (
    <PageBlock
      name="ETF 자금 흐름"
      headline={ready ? flowHeadline(daily ? dailyGroups : groups, comparedDays) : null}
      lead={lead}
      startHere={startHere}
      actions={<Segmented label="자금 기간" mode="pressed" options={WINDOW_OPTIONS} value={window} onChange={onWindow} />}
    >
      {failed ? (
        <ErrorState
          message="ETF 자금 자료를 받지 못했습니다"
          retry={() => void flows.refetch()}
        />
      ) : !ready ? (
        <Skeleton label="ETF 자금 흐름을 불러오는 중" shape="chart" minHeight={FLOW_SKELETON_HEIGHT} />
      ) : tooFewDays ? (
        status.state === "not_configured"
          ? <EmptyState title="자금 자료를 아직 모으지 않습니다" />
          : <EmptyState kind="waiting" title="자금을 셈할 이틀치 자료를 기다리는 중입니다" />
      ) : (daily ? dailyGroups : groups).length === 0 ? (
        <EmptyState title="이 기간에 들고 난 돈이 없습니다" />
      ) : daily ? (
        <DailyFlow groups={dailyGroups} dates={dates} />
      ) : (
        <FlowRows groups={groups} width={pageWidth} onOpenFund={onOpenFund} />
      )}
    </PageBlock>
  );
}
