import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { useCompanyFigures } from "../../api/companyFigures";
import { useFinancials } from "../../api/financials";
import type { KstDate } from "../../api/generated/KstDate";
import type { MoveReasonHistoryDay } from "../../api/generated/MoveReasonHistoryDay";
import type { StockFact } from "../../api/generated/StockFact";
import type { StockStoryEvent } from "../../api/generated/StockStoryEvent";
import type { StockStoryPoint } from "../../api/generated/StockStoryPoint";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useFundamentals, useSymbolInfo } from "../../api/queries";
import { useStockStory } from "../../api/stockStory";
import { formatPercent, formatPrice } from "../../lib/format";
import { addKstDays } from "../../lib/kst";
import { isEtfOrEtn, isStockCode, MARKET_LABEL } from "../../lib/symbol";
import { moveReasonsBeforeQuery } from "../../session/moveReasons";
import { toneOf } from "../market-page/marketFormat";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { STOCK_PAGE } from "../page-rail/pages";
import { PageFrame } from "../pages/PageFrame";
import { useSendSymbol } from "../pages/sendSymbol";
import { PHONE_QUERY, useMediaQuery } from "../../lib/media";
import { yearRange } from "../symbol-card/symbolCardModel";
import { useNewestPrice } from "../symbol-card/useNewestPrice";
import { type AfterSpan, changedSince, happenedAfter } from "./afterModel";
import { AfterStory, StoryChanges } from "./AfterStory";
import { BandSection } from "./BandSection";
import { BusinessHead } from "./BusinessHead";
import { companyBook, type FigureKey, perShareSteps, reasonsOf, type RowKey } from "./figuresModel";
import { FiguresSection } from "./FiguresSection";
import { CompareSection } from "./MarketSection";
import { NowSection, OpenQuestions } from "./NowSection";
import { PriceSection } from "./PriceSection";
import { restated } from "./restatedModel";
import { announcementsOf, quartersKnownOn, withAnnounced } from "./sceneModel";
import { SceneSection } from "./SceneSection";
import { type DayClose, datedName, datedSources, EVENT_RANGE, plainLead, type PriceRangeId, quarterProfits, quarterValues, showsEvents, sourceName, sourcesOf, storyDirection, yearProfits } from "./stockPageModel";
import { StoryEditions } from "./StoryEditions";
import { StoryNext, StoryReasons } from "./StoryParts";
import { useFiveYearCloses, useForeignWeights, useInvestorYear, useThemePeers } from "./useStockPageData";
import "./stockPage.css";

const PARTS = [
  { id: "stock-narrative", label: "내러티브" },
  { id: "stock-figures", label: "기본적 지표" },
  { id: "stock-market", label: "가격과 수급" },
] as const;
const NO_EVENTS: readonly StockStoryEvent[] = [];
const NO_DAYS: readonly DayClose[] = [];
const NO_FACTS: readonly StockFact[] = [];
const NO_REASONS: readonly MoveReasonHistoryDay[] = [];
const PAST_STORY_NOTE = "지난 이야기입니다. 주가와 실적은 지금 값입니다.";
const PAST_SCENES_NOTE = "지난 이야기입니다. 기본적 지표와 가격은 지금 값입니다.";

function StockBody({ info }: { readonly info: SymbolInfo }) {
  const { code, name } = info;
  const venue = info.nxtEnabled ? "combined" : "krx";
  const sendSymbol = useSendSymbol();
  const tabled = useMediaQuery(PHONE_QUERY);
  const { price, rate } = useNewestPrice(code, venue, true);
  const [edition, setEdition] = useState<KstDate | null>(null);
  const answer = useStockStory(code, edition, true);
  const closes = useFiveYearCloses(code, venue);
  const facts = useFundamentals(code).data;
  const { data: quarterly, isPending: awaitsQuarters } = useFinancials(code, "Q", true);
  const annual = useFinancials(code, "Y", true).data;
  const figures = useCompanyFigures(code).data;
  const investors = useInvestorYear(code).data;
  const weights = useForeignWeights(code).data;
  const peers = useThemePeers(code);
  const [range, setRange] = useState<PriceRangeId>("5y");
  const [picked, setPicked] = useState<StockStoryPoint | null>(null);
  const [figure, setFigure] = useState<RowKey>("operatingIncome");
  const priceSection = useRef<HTMLElement>(null);

  const story = answer.data?.story ?? null;
  const editions = answer.data?.editions ?? [];
  const filingFacts = answer.data?.facts ?? NO_FACTS;
  const isPast = story !== null && editions[0] !== undefined && story.date < editions[0].date;
  const quarters = restated(quarterProfits(quarterly), "operating_income", figures);
  const everyQuarter = useMemo(() => withAnnounced(quarterValues(quarterly, "operating_income"), figures), [quarterly, figures]);
  const profits = useMemo(() => yearProfits(annual, quarterly), [annual, quarterly]);
  const book = useMemo(() => companyBook(quarterly, annual, figures), [quarterly, annual, figures]);
  const steps = useMemo(() => perShareSteps(figures), [figures]);
  const days = closes.data ?? NO_DAYS;
  const place = yearRange(price, facts);
  const scened = story !== null && story.yearScenes.length + story.fiveYearScenes.length > 0 ? story : null;
  const told = useFiveYearCloses(code, "krx", scened !== null);
  const tone = story === null ? "flat" : storyDirection(story.type);

  const toldOn = story?.date ?? null;
  const knownQuarters = useMemo(() => (toldOn === null ? everyQuarter : quartersKnownOn(toldOn, everyQuarter, figures)), [toldOn, everyQuarter, figures]);
  const toldQuarters = useMemo(() => restated(knownQuarters, "operating_income", figures, toldOn), [knownQuarters, figures, toldOn]);
  const announcements = useMemo(() => announcementsOf(knownQuarters, figures), [knownQuarters, figures]);
  const everyAnnouncement = useMemo(() => announcementsOf(everyQuarter, figures), [everyQuarter, figures]);
  const nextToldOn = editions.findLast(({ date }) => toldOn !== null && date > toldOn)?.date ?? null;
  const reasons = useQuery({ ...moveReasonsBeforeQuery(code, nextToldOn === null ? null : addKstDays(nextToldOn, 1)), enabled: toldOn !== null }).data ?? NO_REASONS;
  const span = useMemo((): AfterSpan | null => (toldOn === null ? null : { from: toldOn, until: nextToldOn }), [toldOn, nextToldOn]);
  const after = useMemo(() => (span === null ? [] : happenedAfter(span, name, everyAnnouncement, figures, filingFacts, reasons)), [span, name, everyAnnouncement, figures, filingFacts, reasons]);
  const earlierToldOn = editions.find(({ date }) => toldOn !== null && date < toldOn)?.date ?? null;
  const changes = useMemo(() => (earlierToldOn === null ? null : changedSince({ from: earlierToldOn, until: toldOn }, everyAnnouncement, filingFacts)), [earlierToldOn, toldOn, everyAnnouncement, filingFacts]);
  const lastTold = toldQuarters.at(-1);
  const whys = useMemo(() => (lastTold === undefined ? [] : reasonsOf(book, lastTold)), [book, lastTold]);
  const shownCloses = scened === null ? closes : told;

  const showEdition = (date: KstDate) => {
    setPicked(null);
    setEdition(date);
  };

  const pickFigure = (key: FigureKey) => {
    setFigure(key);
    document.getElementById("stock-figures")?.scrollIntoView({ block: "start" });
  };

  const pick = (point: StockStoryPoint) => {
    if (picked === point) {
      setPicked(null);
      return;
    }
    setPicked(point);
    if (!showsEvents(range)) setRange(EVENT_RANGE);
    priceSection.current?.scrollIntoView({ block: "start" });
  };

  return (
    <div className="stock-page" data-testid="stock-page">
      <header className="stock-top">
        <b>{name}</b>
        {price !== null && <span className="stock-now" data-tone={rate === null ? undefined : toneOf(rate)}>{formatPrice(price, false)}{rate !== null && ` ${formatPercent(rate)}`}</span>}
        <span className="stock-note">{MARKET_LABEL[info.market]}</span>
        <nav className="stock-nav" aria-label="종목 분석 차례">
          {PARTS.map(({ id, label }) => <button key={id} type="button" onClick={() => document.getElementById(id)?.scrollIntoView({ block: "start" })}>{label}</button>)}
        </nav>
      </header>

      {answer.data?.business != null && <BusinessHead business={answer.data.business} />}

      <div id="stock-narrative" className="stock-narrative">
        {answer.isPending ? <Skeleton label="이야기를 불러오는 중" rows={3} /> : answer.isError ? <ErrorState message="이야기를 불러오지 못했습니다" retry={() => void answer.refetch()} /> : (
          <div className="stock-story" data-testid="stock-story" data-tone={tone}>
            {story !== null && (
              <div className="stock-story-head">
                <p className="stock-type">{story.type}</p>
                <StoryEditions editions={editions} shown={story.date} onShow={showEdition} />
                {isPast && <p className="stock-note">{scened === null ? PAST_STORY_NOTE : PAST_SCENES_NOTE}</p>}
              </div>
            )}
            <h2 className="page-frame-title">{story?.title ?? "아직 쓴 이야기가 없습니다"}</h2>
            {changes !== null && <StoryChanges lines={changes} since={earlierToldOn!} />}
            {!(tabled && story === null) && <p className="stock-lead">{story?.lead ?? plainLead(place, quarters)}</p>}
          </div>
        )}
        <AfterStory items={after} />

        {shownCloses.isPending ? <Skeleton label="주가를 불러오는 중" shape="chart" minHeight={300} /> : shownCloses.isError ? <ErrorState message="주가를 불러오지 못했습니다" retry={() => void shownCloses.refetch()} /> : shownCloses.data.length > 1 && (scened !== null ? <SceneSection key={scened.date} story={scened} market={info.market} days={shownCloses.data} announcements={announcements} /> : (
          <PriceSection
            name={name}
            days={shownCloses.data}
            events={story?.events ?? NO_EVENTS}
            picked={story === null || picked === null ? null : { point: picked, sources: datedSources(story, picked) }}
            profits={profits}
            tone={tone}
            range={range}
            onRange={setRange}
            section={priceSection}
            sourceNames={(event) => (story === null ? "" : sourcesOf(story, event.sources).map((source) => sourceName(source)).join(" · "))}
          />
        ))}

        {story !== null && span !== null && (
          <div className="page-sections">
            <NowSection story={story} told={lastTold} reasons={whys} onPick={pickFigure} />
            <OpenQuestions story={story} span={span} announcements={everyAnnouncement} />
            <StoryReasons story={story} picked={picked} onPick={pick} />
            <StoryNext story={story} />
          </div>
        )}
      </div>

      <div className="page-sections">
        <FiguresSection code={code} chosen={figure} onChoose={setFigure} book={book} inventories={figures?.inventories ?? []} isPending={awaitsQuarters} steps={steps} days={days} peers={peers} />
        {days.length > 1 && (
          <section className="page-section stock-market" aria-label="가격과 수급" id="stock-market">
            <CompareSection name={name} market={info.market} days={days} peers={peers} onOpenChart={() => sendSymbol({ code, name })} />
            {investors !== undefined && investors.days.length > 0 && <BandSection days={days} investors={investors} weights={weights ?? []} />}
          </section>
        )}
      </div>

      {story !== null && <footer className="stock-foot">기사와 공시를 바탕으로 쓴 글입니다. 투자 권유가 아닙니다. {datedName(story.date)} 기준입니다.</footer>}
    </div>
  );
}

function useShownCode(): string {
  const { code = "" } = useParams<{ code: string }>();
  const [shown, setShown] = useState(code);
  if (code !== "" && code !== shown) setShown(code);
  return code === "" ? shown : code;
}

export function StockPage() {
  const code = useShownCode();
  const valid = isStockCode(code);
  const info = useSymbolInfo(valid ? code : null);
  const title = info.data === undefined ? STOCK_PAGE.label : `${info.data.name} ${STOCK_PAGE.label}`;
  return (
    <PageFrame title={title} titleDisplay="sr-only">
      {!valid ? <EmptyState title="종목 코드를 확인해 주세요">주소의 종목 코드는 여섯 자리입니다.</EmptyState>
        : info.isError ? <ErrorState message="종목을 불러오지 못했습니다" retry={() => void info.refetch()} />
        : info.data === undefined ? <Skeleton label="종목을 불러오는 중" rows={4} />
        : isEtfOrEtn(info.data.kind) ? <EmptyState title="ETF와 ETN은 종목 분석이 없습니다">ETF 화면에서 구성 종목과 자금 흐름을 볼 수 있습니다.</EmptyState>
        : <StockBody key={code} info={info.data} />}
    </PageFrame>
  );
}
