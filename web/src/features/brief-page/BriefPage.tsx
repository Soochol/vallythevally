import { useSearchParams } from "react-router";
import type { MarketBrief } from "../../api/generated/MarketBrief";
import { useMarketBriefs } from "../../api/marketBriefs";
import { ChevronLeftIcon, ChevronRightIcon } from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { labelOfPage } from "../page-rail/pages";
import { PageFrame } from "../pages/PageFrame";
import { BriefArticles, Sources } from "./BriefParts";
import { BRIEF_SLOTS, dateParam, dayTitle, shownBrief } from "./briefModel";
import { ClosingBoard } from "./ClosingBoard";
import { EveningBoard } from "./EveningBoard";
import { MorningBoard } from "./MorningBoard";
import "./briefPage.css";

const DATE_PARAM = "date";
const SLOT_PARAM = "slot";

function BriefBoard({ brief: { board, date } }: { readonly brief: MarketBrief }) {
  switch (board.slot) {
    case "06":
      return <MorningBoard board={board} date={date} />;
    case "16":
      return <ClosingBoard board={board} />;
    case "20":
      return <EveningBoard board={board} date={date} />;
  }
}

function BriefBody({ brief }: { readonly brief: MarketBrief }) {
  const { time, question } = BRIEF_SLOTS.find(({ slot }) => slot === brief.board.slot)!;
  return (
    <BriefArticles brief={brief}>
      <header className="brief-head">
        <p className="brief-note">{question}</p>
        <h2 className="page-frame-title">{brief.headline}</h2>
        <ol>{brief.lines.map((line) => <li key={line.text}>{line.text} <Sources ids={line.sources} /></li>)}</ol>
        <p className="brief-note">{time} 기준 · 근거 기사와 공시 {brief.sources.length}건</p>
      </header>
      <BriefBoard brief={brief} />
      <footer className="brief-note">기사와 공시, 시세를 바탕으로 쓴 글입니다. 투자 권유가 아닙니다.</footer>
    </BriefArticles>
  );
}

export function BriefPage() {
  const [params, setParams] = useSearchParams();
  const answer = useMarketBriefs(dateParam(params.get(DATE_PARAM)));
  const go = (date: string, slot?: string) => setParams(slot === undefined ? { [DATE_PARAM]: date } : { [DATE_PARAM]: date, [SLOT_PARAM]: slot }, { replace: true });

  const page = () => {
    if (answer.isPending) return <Skeleton label="시황을 불러오는 중" rows={6} />;
    if (answer.data === undefined) return <ErrorState message="시황을 불러오지 못했습니다" retry={() => void answer.refetch()} />;
    const { date, previous, next, briefs } = answer.data;
    if (date === null) return <EmptyState title="아직 나온 시황이 없습니다">거래일마다 06:00, 16:00, 20:00에 그날의 시황을 정리합니다.</EmptyState>;
    const shown = shownBrief(briefs, params.get(SLOT_PARAM));
    return (
      <div className="brief-page" data-testid="brief-page">
        <nav className="brief-days" aria-label="시황 날짜">
          <button type="button" className="icon-btn" aria-label="이전 시황" disabled={previous === null} onClick={() => previous !== null && go(previous)}><ChevronLeftIcon size={16} /></button>
          <b>{dayTitle(date)}</b>
          <button type="button" className="icon-btn" aria-label="다음 시황" disabled={next === null} onClick={() => next !== null && go(next)}><ChevronRightIcon size={16} /></button>
        </nav>
        <div className="brief-slots" role="group" aria-label="시황 시각">
          {BRIEF_SLOTS.map(({ slot, time, name }) => (
            <button key={slot} type="button" aria-pressed={shown?.board.slot === slot} disabled={!briefs.some((brief) => brief.board.slot === slot)} onClick={() => go(date, slot)}>
              <time>{time}</time>{name}
            </button>
          ))}
        </div>
        {shown === undefined ? <EmptyState title="이 날에 나온 시황이 없습니다" /> : <BriefBody key={`${shown.date}${shown.board.slot}`} brief={shown} />}
      </div>
    );
  };

  return <PageFrame title={labelOfPage("brief")} titleDisplay="sr-only">{page()}</PageFrame>;
}
