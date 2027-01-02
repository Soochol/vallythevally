import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEtfRiver } from "../../../api/etf";
import type { EtfRiver } from "../../../api/generated/EtfRiver";
import { useElementSize } from "../../heatmap-page/useElementSize";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import type { FlowWindow } from "./desktopUrl";
import { dayText } from "./etfText";
import { FlowDays } from "./FlowDays";
import type { FlowScope } from "./fundThemes";
import { busiestSentence, dayFlows, flowFunds, moneyRiver, riverHeadline, type RiverTarget } from "./moneyRiver";
import { MoneyRiver } from "./MoneyRiver";
import { NarrowRiver } from "./NarrowRiver";
import { PageBlock } from "./PageBlock";
import { usualFlows } from "./usualFlow";

const MIN_COLLECTED_DAYS = 2;
const STRIP_DAYS = 20;
const FLOW_SKELETON_HEIGHT = 820;
const NARROWEST_FOUR_STEPS = 720;
const NO_RIVER: Pick<EtfRiver, "dates" | "funds" | "stocks"> = { dates: [], funds: [], stocks: [] };

const WINDOW_OPTIONS: readonly SegmentedOption<FlowWindow>[] = [
  { value: "1", label: "1일" },
  { value: "5", label: "5일" },
  { value: "20", label: "20일" },
];

const SCOPE_OPTIONS: readonly SegmentedOption<FlowScope>[] = [
  { value: "themes", label: "업종과 테마" },
  { value: "domestic", label: "국내 주식" },
  { value: "all", label: "모든 ETF" },
];

export interface FlowChoice {
  readonly window: FlowWindow;
  readonly scope: FlowScope;
  readonly theme: string | null;
}

function useRefreshOnceListed(listReady: boolean | undefined) {
  const client = useQueryClient();
  const waited = useRef(false);
  useEffect(() => {
    if (listReady === false) waited.current = true;
    if (listReady !== true || !waited.current) return;
    waited.current = false;
    void client.invalidateQueries({ queryKey: ["etf"], predicate: ({ queryKey }) => queryKey[1] !== "river" });
  }, [client, listReady]);
}

export function FlowSection({ choice, holdingsDate, startHere, nested = false, onChoice, onOpenFund, onOpenStock }: { choice: FlowChoice; holdingsDate: string | null; startHere: boolean; nested?: boolean; onChoice: (patch: Partial<FlowChoice>) => void; onOpenFund: (code: string, trigger: HTMLElement) => void; onOpenStock: (code: string, trigger: HTMLElement) => void }) {
  const { window, scope, theme } = choice;
  const river = useEtfRiver();
  const body = useRef<HTMLDivElement>(null);
  const { w: width } = useElementSize(body);
  const [pickedDate, setPickedDate] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const { dates } = river.data ?? NO_RIVER;
  const picked = pickedDate === null ? -1 : dates.indexOf(pickedDate);
  const end = picked === -1 ? dates.length - 1 : picked;
  const spanDays = Number(window);
  const span = useMemo(() => ({ from: Math.max(0, end - spanDays + 1), to: end }), [end, spanDays]);
  const funds = useMemo(() => (river.data === undefined ? [] : flowFunds(river.data, scope, theme)), [river.data, scope, theme]);
  const usual = useMemo(() => usualFlows(funds, span), [funds, span]);
  const branches = useMemo(() => moneyRiver(funds, river.data?.stocks ?? [], span), [funds, river.data, span]);
  const source = useMemo(() => ({ funds, stocks: river.data?.stocks ?? [], dates, span }), [funds, river.data, dates, span]);
  const days = useMemo(() => dayFlows(funds, dates, STRIP_DAYS), [funds, dates]);
  const firstShown = dates.length - days.length;
  const selectDay = useCallback((index: number) => setPickedDate(dates[firstShown + index] ?? null), [dates, firstShown]);
  const latest = dates.at(-1);
  const status = river.data?.status;
  const listReady = river.data?.listReady;
  useRefreshOnceListed(listReady);

  const lead = latest === undefined ? [] : [
    busiestSentence(branches, usual, theme !== null, spanDays),
    holdingsDate !== null && latest < holdingsDate ? `자금 자료는 ${dayText(latest)}까지만 있어 구성 자료보다 늦습니다.` : null,
  ].filter((sentence) => sentence !== null);

  const open = (target: RiverTarget, trigger: HTMLElement) => {
    if (target.kind === "theme") onChoice({ theme: target.theme });
    else if (target.kind === "fund") onOpenFund(target.code, trigger);
    else onOpenStock(target.code, trigger);
  };
  const drawing = width > 0 && width < NARROWEST_FOUR_STEPS
    ? <NarrowRiver branches={branches} usual={usual} source={source} onOpen={open} />
    : <MoneyRiver branches={branches} usual={usual} spanDays={spanDays} source={source} themeOpen={theme !== null} onOpen={open} />;

  return (
    <PageBlock
      name="ETF 자금 흐름"
      headline={latest === undefined ? null : riverHeadline(funds, span, dates, theme)}
      lead={lead.length === 0 ? undefined : lead.join(" ")}
      startHere={startHere}
      nested={nested}
      actions={
        <>
          {theme !== null && <button type="button" className="btn" onClick={() => onChoice({ theme: null })}>{theme} 닫기</button>}
          <Segmented label="볼 ETF" mode="pressed" options={SCOPE_OPTIONS} value={scope} onChange={(next) => onChoice({ scope: next, theme: null })} />
          <Segmented label="자금 기간" mode="pressed" options={WINDOW_OPTIONS} value={window} onChange={(next) => onChoice({ window: next })} />
        </>
      }
    >
      <div ref={body} className="eb-flow">
        {status === undefined ? (
          river.isError
            ? <ErrorState message="ETF 자금 자료를 받지 못했습니다" retry={() => void river.refetch()} />
            : <Skeleton label="ETF 자금 흐름을 불러오는 중" shape="chart" minHeight={FLOW_SKELETON_HEIGHT} />
        ) : status.state === "not_configured" ? (
          <EmptyState title="자금 자료를 아직 모으지 않습니다" />
        ) : !listReady ? (
          <EmptyState kind="waiting" title="ETF 목록을 불러오는 중입니다">목록이 모두 들어오면 저절로 보입니다</EmptyState>
        ) : status.collectedDays < MIN_COLLECTED_DAYS || latest === undefined ? (
          <EmptyState kind="waiting" title="자금을 셈할 이틀치 자료를 기다리는 중입니다" />
        ) : (
          <>
            {branches.length === 0 ? <EmptyState title="이 기간에 들고 난 돈이 없습니다" /> : drawing}
            <FlowDays days={days} spanDays={spanDays} selected={Math.max(0, end - firstShown)} playing={playing} onSelect={selectDay} onPlaying={setPlaying} />
          </>
        )}
      </div>
    </PageBlock>
  );
}
