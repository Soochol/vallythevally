import { useMemo, useRef, useState } from "react";
import { useParams } from "react-router";
import { useFinancials } from "../../api/financials";
import type { KstDate } from "../../api/generated/KstDate";
import type { StockStoryEvent } from "../../api/generated/StockStoryEvent";
import type { StockStoryPoint } from "../../api/generated/StockStoryPoint";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useFundamentals, useSymbolInfo } from "../../api/queries";
import { useStockStory } from "../../api/stockStory";
import { formatPercent, formatPrice } from "../../lib/format";
import { isEtfOrEtn, isStockCode, MARKET_LABEL } from "../../lib/symbol";
import { toneOf } from "../market-page/marketFormat";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { STOCK_PAGE } from "../page-rail/pages";
import { PageFrame } from "../pages/PageFrame";
import { useSendSymbol } from "../pages/sendSymbol";
import { yearRange } from "../symbol-card/symbolCardModel";
import { useNewestPrice } from "../symbol-card/useNewestPrice";
import { InvestorSection } from "./InvestorSection";
import { NumbersSection } from "./NumbersSection";
import { PeerSection } from "./PeerSection";
import { PriceSection } from "./PriceSection";
import { datedName, datedSources, EVENT_RANGE, latestDebtRatio, plainLead, type PriceRangeId, quarterProfits, showsEvents, sourceName, sourcesOf, storyDirection, yearProfits } from "./stockPageModel";
import { StoryEditions } from "./StoryEditions";
import { StoryNext, StoryReasons } from "./StoryParts";
import { useFiveYearCloses, useInvestorTotals, useThemePeers } from "./useStockPageData";
import "./stockPage.css";

const NO_EVENTS: readonly StockStoryEvent[] = [];
const PAST_STORY_NOTE = "지난 이야기입니다. 주가와 실적은 지금 값입니다.";

function StockBody({ info }: { readonly info: SymbolInfo }) {
  const { code, name } = info;
  const venue = info.nxtEnabled ? "combined" : "krx";
  const sendSymbol = useSendSymbol();
  const { price, rate } = useNewestPrice(code, venue, true);
  const [edition, setEdition] = useState<KstDate | null>(null);
  const answer = useStockStory(code, edition, true);
  const closes = useFiveYearCloses(code, venue, true);
  const facts = useFundamentals(code).data;
  const quarterly = useFinancials(code, "Q", true).data;
  const annual = useFinancials(code, "Y", true).data;
  const investors = useInvestorTotals(code, true).data;
  const { peers, rates } = useThemePeers(code, !closes.isPending);
  const [range, setRange] = useState<PriceRangeId>("5y");
  const [picked, setPicked] = useState<StockStoryPoint | null>(null);
  const priceSection = useRef<HTMLElement>(null);

  const story = answer.data?.story ?? null;
  const editions = answer.data?.editions ?? [];
  const isPast = story !== null && editions[0] !== undefined && story.date < editions[0].date;
  const quarters = quarterProfits(quarterly);
  const profits = useMemo(() => yearProfits(annual, quarterly), [annual, quarterly]);
  const place = yearRange(price, facts);
  const tone = story === null ? "flat" : storyDirection(story.type);

  const showEdition = (date: KstDate) => {
    setPicked(null);
    setEdition(date);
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
        <button type="button" className="btn" onClick={() => sendSymbol({ code, name })}>차트에서 보기</button>
      </header>

      {answer.isPending ? <Skeleton label="이야기를 불러오는 중" rows={3} /> : answer.isError ? <ErrorState message="이야기를 불러오지 못했습니다" retry={() => void answer.refetch()} /> : (
        <div className="stock-story" data-testid="stock-story" data-tone={tone}>
          {story !== null && (
            <div className="stock-story-head">
              <p className="stock-type">{story.type}</p>
              <StoryEditions editions={editions} shown={story.date} onShow={showEdition} />
              {isPast && <p className="stock-note">{PAST_STORY_NOTE}</p>}
            </div>
          )}
          <h2 className="page-frame-title">{story?.title ?? "아직 쓴 이야기가 없습니다"}</h2>
          <p className="stock-lead">{story?.lead ?? plainLead(place, quarters)}</p>
        </div>
      )}

      {closes.isPending ? <Skeleton label="주가를 불러오는 중" shape="chart" minHeight={300} /> : closes.isError ? <ErrorState message="주가를 불러오지 못했습니다" retry={() => void closes.refetch()} /> : closes.data.length > 1 && (
        <PriceSection
          name={name}
          days={closes.data}
          events={story?.events ?? NO_EVENTS}
          picked={story === null || picked === null ? null : { point: picked, sources: datedSources(story, picked) }}
          profits={profits}
          tone={tone}
          range={range}
          onRange={setRange}
          section={priceSection}
          sourceNames={(event) => (story === null ? "" : sourcesOf(story, event.sources).map(sourceName).join(" · "))}
        />
      )}

      <div className="page-sections">
        {story !== null && <StoryReasons story={story} picked={picked} onPick={pick} />}
        {investors !== undefined && investors.days.length > 1 && <InvestorSection totals={investors} />}
        <NumbersSection quarters={quarters} debtRatio={latestDebtRatio(quarterly)} facts={facts} range={place} />
        {peers !== null && rates !== undefined && rates.length > 1 && <PeerSection code={code} peers={peers} rates={rates} />}
        {story !== null && <StoryNext story={story} />}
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
