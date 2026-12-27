import { useRef, useState } from "react";
import type { Market } from "../../api/generated/Market";
import type { MarketNetLeaderRow } from "../../api/generated/MarketNetLeaderRow";
import type { MarketOverviewStreakBoard } from "../../api/generated/MarketOverviewStreakBoard";
import type { RankingInvestor } from "../../api/generated/RankingInvestor";
import { SymbolMark } from "../list/SymbolMark";
import { EmptyState } from "../overlay/State";
import { useMarketStreaks } from "../../session/marketOverview";
import { useSendSymbol } from "../pages/sendSymbol";
import { useOverviewOn } from "../status/marketFeed";
import { Segmented } from "../ui/Segmented";
import { EmptyNote, FeedUnavailable, Loaded, PartView } from "./CardPart";
import { INSTITUTION_DETAIL_LINES, LINE_LABEL, TOGGLE_LINES, type ToggleLine } from "./cumulativeLines";
import { MARKET_LABEL } from "./derivedFormat";
import type { DetailCoverage, FlowFigures } from "./flowFigures";
import { receivedPeriodLabel, type FlowPeriod } from "./flowPeriod";
import { pairHeadline } from "./flowStory";
import { formatEok, signedEok, signedRate, toneOf } from "./marketFormat";
import { MarketSection } from "./MarketSection";
import { sectionOf } from "./marketSections";
import { MARKETS } from "./marketUrlState";
import { isNetLeadersWaiting, NET_LEADER_INVESTORS, NET_LEADERS_WAITING_TITLE } from "./netLeadersView";
import type { TopSelectionControls } from "./topSelection";
import { useFlowFigures } from "./useFlowFigures";
import { useInView } from "./useInView";
import { useNetLeaders } from "./useNetLeaders";
import "./investors.css";
import { topic } from "../../lib/josa";

const SECTION = sectionOf("leaders");
const LEADERS_SKELETON = { shape: "card", minHeight: "var(--iv-table-h)" } as const;
const BAR_REACH_PERCENT = 48;
const SHOWN_ROWS = 5;
const MISSING = "—";

const STREAK_MIN_DAYS = 3;

const LEADER_SPANS = [
  { value: "today", label: "오늘" },
  { value: "streak", label: "며칠째" },
] as const;
type LeaderSpan = (typeof LEADER_SPANS)[number]["value"];

type StreakInvestor = keyof MarketOverviewStreakBoard;

const isStreakInvestor = (investor: RankingInvestor): investor is StreakInvestor => investor === "foreign" || investor === "institution";

type FiguresByMarket = Record<Market, FlowFigures | null>;

const WHOLE_INVESTORS = [
  { value: "foreign", label: "외국인" },
  { value: "institution", label: "기관 전체" },
] as const;

const hasLeaders = (line: ToggleLine): line is ToggleLine & RankingInvestor => NET_LEADER_INVESTORS.some((entry) => entry.value === line);

const amountText = (value: number | null): string => (value === null ? MISSING : Math.round(value) === 0 ? "0" : signedEok(Math.round(value)));

function coverageTextOf(kospi: DetailCoverage | null, kosdaq: DetailCoverage | null): string | null {
  const shown = [["코스피", kospi], ["코스닥", kosdaq]] as const;
  const texts = shown.flatMap(([label, coverage]) => (coverage === null ? [] : [{ label, days: `${coverage.days}/${coverage.total}일` }]));
  if (texts.length === 0) return null;
  return texts.length === 2 && texts[0]!.days === texts[1]!.days ? texts[0]!.days : texts.map(({ label, days }) => `${label} ${days}`).join(", ");
}

function PeriodNote({ period, receivedDays, coverage }: { period: FlowPeriod; receivedDays: number | null; coverage: string | null }) {
  return (
    <>
      막대는 최근 {receivedPeriodLabel(period, receivedDays)} 합계
      {coverage !== null && <>(세부 주체는 <span className="mk-num" data-testid="institution-detail-coverage">{coverage}</span>만 있음)</>}
      , 종목은 오늘 기준
    </>
  );
}

function WholeButton({ value, label, figures, selected, onPick }: { value: "foreign" | "institution"; label: string; figures: FiguresByMarket; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" className="iv-whole" data-line={value} aria-pressed={selected} onClick={onPick}>
      <span className="iv-whole-name">{label}</span>
      <span className="iv-whole-values">
        {MARKETS.map((market) => {
          const amount = figures[market]?.[value] ?? null;
          return (
            <span key={market}>
              {MARKET_LABEL[market]} <b className="mk-num" data-tone={amount === null ? undefined : toneOf(amount)}>{amountText(amount)}</b>
            </span>
          );
        })}
      </span>
    </button>
  );
}

function DetailAmount({ market, value }: { market: Market; value: number | null }) {
  return (
    <small className="iv-detail-amount mk-num" data-market={market} data-tone={value === null ? undefined : toneOf(Math.round(value))} aria-label={`${MARKET_LABEL[market]} ${amountText(value)}`}>
      {amountText(value)}
    </small>
  );
}

function DetailBar({ market, value, reach }: { market: Market; value: number | null; reach: number }) {
  const share = value === null || reach === 0 ? 0 : (Math.abs(value) / reach) * BAR_REACH_PERCENT;
  const side = value !== null && value < 0 ? "down" : "up";
  const offset = side === "down" ? { top: "50%" } : { bottom: "50%" };
  return (
    <span className="iv-bar" data-market={market} data-side={side}>
      {share > 0 && <i style={{ ...offset, height: `max(${share}%, 1px)` }} aria-hidden="true" />}
    </span>
  );
}

interface LeaderRow {
  readonly code: string;
  readonly name: string;
  readonly netEok: number;
  readonly detail: string;
  readonly tone: "up" | "down" | "flat" | undefined;
}

const todayRow = (row: MarketNetLeaderRow): LeaderRow => ({
  code: row.code,
  name: row.name,
  netEok: row.netEok,
  detail: row.changeRate === null ? MISSING : signedRate(row.changeRate),
  tone: row.changeRate === null ? undefined : toneOf(row.changeRate),
});

const streakRows = (board: MarketOverviewStreakBoard, investor: StreakInvestor): LeaderRow[] =>
  board[investor]
    .filter((row) => Math.abs(Number(row.days)) >= STREAK_MIN_DAYS)
    .toSorted((a, b) => Math.abs(b.netEok) - Math.abs(a.netEok))
    .slice(0, SHOWN_ROWS)
    .map((row) => ({ code: row.code, name: row.name, netEok: row.netEok, detail: `${Math.abs(Number(row.days))}일째`, tone: undefined }));

function LeaderCell({ row, side, reach }: { row: LeaderRow | undefined; side: "sell" | "buy"; reach: number }) {
  const send = useSendSymbol();
  if (row === undefined) return <span className="iv-leader" data-side={side} aria-hidden="true" />;
  return (
    <button type="button" className="iv-leader" data-side={side} data-code={row.code} data-opens-chart="" onClick={() => send({ code: row.code, name: row.name })}>
      <i style={{ width: `${Math.max(2, (Math.abs(row.netEok) / Math.max(reach, 1)) * 100)}%` }} aria-hidden="true" />
      <SymbolMark code={row.code} name={row.name} />
      <span className="iv-leader-name">
        <b data-symbol-name="">{row.name}</b>
        <small className="mk-num" data-tone={row.tone}>{row.detail}</small>
      </span>
      <span className="iv-leader-amount mk-num">{formatEok(Math.abs(row.netEok))}</span>
    </button>
  );
}

function MarketLeaders({ market, bought, sold, label }: { market: Market; bought: readonly LeaderRow[]; sold: readonly LeaderRow[]; label: string }) {
  const rows = Math.min(SHOWN_ROWS, Math.max(bought.length, sold.length));
  const reach = Math.max(0, ...[...bought, ...sold].map((row) => Math.abs(row.netEok)));
  return (
    <section className="iv-market" data-market={market} aria-label={`${MARKET_LABEL[market]} ${label}`}>
      <h3 className="page-part-title">{MARKET_LABEL[market]}</h3>
      {rows === 0 ? (
        <EmptyNote>종목이 없습니다</EmptyNote>
      ) : (
        <>
          <div className="iv-pair iv-sides" aria-hidden="true"><span>판 종목</span><span>산 종목</span></div>
          {Array.from({ length: rows }, (_, index) => (
            <div key={index} className="iv-pair">
              <LeaderCell row={sold[index]} side="sell" reach={reach} />
              <LeaderCell row={bought[index]} side="buy" reach={reach} />
            </div>
          ))}
        </>
      )}
    </section>
  );
}

function MarketStreaks({ market, investor, enabled }: { market: Market; investor: StreakInvestor; enabled: boolean }) {
  const query = useMarketStreaks(market, { enabled });
  return (
    <Loaded query={query} label="연속 매매 종목" skeleton={LEADERS_SKELETON}>
      {(card) => (
        <PartView part={card.buying} onRetry={() => void query.refetch()}>
          {(buying) => (
            <PartView part={card.selling} onRetry={() => void query.refetch()}>
              {(selling) => <MarketLeaders market={market} bought={streakRows(buying, investor)} sold={streakRows(selling, investor)} label="연속 매매 종목" />}
            </PartView>
          )}
        </PartView>
      )}
    </Loaded>
  );
}

export function InvestorsSection({ selection, period, enabled }: { selection: TopSelectionControls; period: FlowPeriod; enabled: boolean }) {
  const sectionRef = useRef<HTMLElement>(null);
  const inView = useInView(sectionRef);
  const { investor, setInvestor, supported, query, session } = useNetLeaders(enabled && inView);
  const { figures: kospi, detailCoverage: kospiCoverage, receivedDays } = useFlowFigures("kospi", period, enabled);
  const { figures: kosdaq, detailCoverage: kosdaqCoverage } = useFlowFigures("kosdaq", period, enabled);
  const figures: FiguresByMarket = { kospi, kosdaq };
  const [span, setSpan] = useState<LeaderSpan>("today");
  const streaksOn = useOverviewOn("streaks") && supported;
  const streakInvestor = streaksOn && span === "streak" && isStreakInvestor(investor) ? investor : null;
  const reach = Math.max(0, ...TOGGLE_LINES.flatMap((line) => MARKETS.map((market) => Math.abs(figures[market]?.[line] ?? 0))));
  const headline = pairHeadline(INSTITUTION_DETAIL_LINES.flatMap((line) => {
    const value = kospi?.[line] ?? null;
    return value === null ? [] : [{ label: LINE_LABEL[line], value }];
  }));
  const investorLabel = NET_LEADER_INVESTORS.find((entry) => entry.value === investor)?.label ?? "";

  const usable = (line: ToggleLine) => hasLeaders(line) || selection.lines.has(line) || MARKETS.some((market) => (figures[market]?.[line] ?? null) !== null);

  const showOnlyLine = (line: ToggleLine | null) => {
    for (const shown of selection.lines) if (shown !== line) selection.toggleLine(shown);
    if (line !== null) selection.toggleLine(line);
  };
  const pickWhole = (value: "foreign" | "institution") => {
    showOnlyLine(null);
    setInvestor(value);
  };
  const changeSpan = (next: LeaderSpan) => {
    setSpan(next);
    if (next === "streak" && !isStreakInvestor(investor)) pickWhole("foreign");
  };

  const pickLine = (line: ToggleLine) => {
    setSpan("today");
    showOnlyLine(line);
    if (hasLeaders(line)) setInvestor(line);
  };

  return (
    <MarketSection
      section={SECTION}
      sectionRef={sectionRef}
      headline={headline}
      actions={streaksOn ? <Segmented<LeaderSpan> label="매매 기간" mode="pressed" size="sm" value={streakInvestor === null ? "today" : "streak"} options={LEADER_SPANS} onChange={changeSpan} /> : undefined}
      meta={period === "today" ? undefined : <PeriodNote period={period} receivedDays={receivedDays} coverage={coverageTextOf(kospiCoverage, kosdaqCoverage)} />}
    >
      <div className="iv-body">
        <div className="iv-who">
          <div className="iv-wholes" role="group" aria-label="외국인·기관 고르기">
            {WHOLE_INVESTORS.map(({ value, label }) => (
              <WholeButton key={value} value={value} label={label} figures={figures} selected={investor === value} onPick={() => pickWhole(value)} />
            ))}
          </div>
          <p className="iv-legend" aria-hidden="true"><span data-market="kospi">코스피</span><span data-market="kosdaq">코스닥</span></p>
          <div className="iv-details" role="group" aria-label="세부 주체 고르기" data-testid="institution-detail">
            {TOGGLE_LINES.map((line) => (
              <button key={line} type="button" className="iv-detail" data-line={line} aria-pressed={selection.lines.has(line)} disabled={!usable(line)} onClick={() => pickLine(line)}>
                <span className="iv-detail-name">{LINE_LABEL[line]}</span>
                {MARKETS.map((market) => <DetailAmount key={market} market={market} value={figures[market]?.[line] ?? null} />)}
                <span className="iv-bars" aria-hidden="true">
                  {MARKETS.map((market) => <DetailBar key={market} market={market} value={figures[market]?.[line] ?? null} reach={reach} />)}
                </span>
              </button>
            ))}
          </div>
        </div>
        <div className="iv-leaders" data-testid="net-leaders">
          {!supported ? (
            <FeedUnavailable />
          ) : streakInvestor !== null ? (
            <>
              <p className="iv-leaders-who" aria-live="polite"><b>{topic(investorLabel)}</b> {STREAK_MIN_DAYS}일 이상 이어서 이 종목을 사고팔았습니다</p>
              <div className="iv-markets">{MARKETS.map((market) => <MarketStreaks key={market} market={market} investor={streakInvestor} enabled={enabled && inView} />)}</div>
            </>
          ) : (
            <Loaded query={query} label="순매수 상위 종목" skeleton={LEADERS_SKELETON}>
              {(card) =>
                isNetLeadersWaiting(card, session) ? (
                  <EmptyState kind="waiting" title={NET_LEADERS_WAITING_TITLE} />
                ) : (
                  <>
                    {MARKETS.some((market) => card[market].netBuy.length + card[market].netSell.length > 0) && (
                      <p className="iv-leaders-who" aria-live="polite">오늘 <b>{topic(investorLabel)}</b> 이 종목을 사고팔았습니다</p>
                    )}
                    <div className="iv-markets">{MARKETS.map((market) => <MarketLeaders key={market} market={market} bought={card[market].netBuy.map(todayRow)} sold={card[market].netSell.map(todayRow)} label="순매수 상위" />)}</div>
                  </>
                )
              }
            </Loaded>
          )}
        </div>
      </div>
    </MarketSection>
  );
}
