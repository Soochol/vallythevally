import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { LeadingSectorMember } from "../../api/generated/LeadingSectorMember";
import type { LeadingSectors as LeadingSectorsAnswer } from "../../api/generated/LeadingSectors";
import { formatKrwCompact, formatPercent, formatPrice } from "../../lib/format";
import { rateSide } from "../../lib/heat/colors";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { Notice } from "../ui/Notice";
import { koreanMonthDay, newsGroups, sectorTraded, shownMembers, slippedFromHigh } from "./leadingSectors";
import { LeadingSectorsBoard } from "./LeadingSectorsBoard";
import { SectorStars, SilverFill } from "./SectorStars";
import { useHoverPlate } from "./useHoverPlate";
import "./leadingSectors.css";

const LONG_NAME_CHARS = 11;

function MemberRow({ member }: { member: LeadingSectorMember }) {
  const send = useSendSymbol();
  return (
    <li>
      <button type="button" className="hm-lead-row" data-opens-chart="press" data-code={member.symbol} onClick={() => send({ code: member.symbol, name: member.name })}>
        <span className="hm-lead-row-name" data-long={member.name.length >= LONG_NAME_CHARS ? "" : undefined}>{member.name}</span>
        <span className="hm-lead-row-price">{formatPrice(member.price, false)}</span>
        <span className="hm-lead-row-high">고가 {formatPercent(member.highRate)}</span>
        <span className="hm-lead-row-rate" data-side={rateSide(member.changeRate)}>{formatPercent(member.changeRate)}</span>
        <span className="hm-lead-row-traded">{formatKrwCompact(member.tradedMillionWon, "short")}</span>
      </button>
    </li>
  );
}

function SectorPanel({ sector, themeId, onZoom }: { sector: LeadingSector; themeId: string | undefined; onZoom(themeId: string): void }) {
  const { plate, track } = useHoverPlate(".hm-lead-row");
  return (
    <section className="hm-lead-sector" aria-label={sector.name}>
      <header className="hm-lead-head">
        <h2 className="hm-lead-name page-part-title">
          {themeId === undefined ? sector.name : (
            <button type="button" data-zoom-trigger={themeId} aria-label={`${sector.name} 크게 보기`} onClick={() => onZoom(themeId)}>{sector.name}</button>
          )}
        </h2>
        <SectorStars name={sector.name} stars={sector.stars} />
        {slippedFromHigh(sector.members) && <span className="hm-lead-slipped">고가에서 밀림</span>}
        <span className="hm-lead-traded">{formatKrwCompact(sectorTraded(sector), "short")}</span>
      </header>
      <p className="hm-lead-summary"><a href={sector.article.url} target="_blank" rel="noopener noreferrer">{sector.summary}</a></p>
      <div className="hm-row-plates hm-lead-rows" {...track}>
        <span ref={plate} className="hm-hover-plate" aria-hidden="true" />
        <ul>{shownMembers(sector.members).map((member) => <MemberRow key={member.symbol} member={member} />)}</ul>
      </div>
    </section>
  );
}

interface Props {
  board: boolean;
  answer: LeadingSectorsAnswer | undefined;
  failed: boolean;
  themeIds: ReadonlyMap<string, string>;
  onRetry(): void;
  onZoom(themeId: string): void;
}

export function LeadingSectors({ board, answer, failed, themeIds, onRetry, onZoom }: Props) {
  if (answer === undefined) {
    return failed ? <ErrorState message="주도섹터를 받지 못했습니다" retry={onRetry} /> : <Skeleton label="주도섹터를 불러오는 중" shape="row" retry={onRetry} />;
  }
  const day = answer.latest;
  if (day === null) return <EmptyState title="주도섹터 분석이 아직 없습니다">장중 고가가 8% 이상 오른 종목이 세 개 넘게 모이고 호재가 있는 섹터를 보입니다</EmptyState>;
  if (day.sectors.length === 0) return <EmptyState title={`${koreanMonthDay(day.date)}에는 주도섹터가 없습니다`} />;
  const groups = newsGroups(day, answer.isToday);
  return (
    <div className="hm-lead" data-board={board ? "" : undefined}>
      <SilverFill />
      {failed && <Notice tone="warning" action={{ label: "다시 시도", onClick: onRetry }}>주도섹터를 받지 못해 마지막으로 받은 내용을 보이고 있습니다</Notice>}
      {!board && !answer.isToday && <p className="hm-lead-date">{koreanMonthDay(day.date)} 분석입니다</p>}
      {board ? <LeadingSectorsBoard groups={groups} /> : groups.map((group) => (
        <section key={group.label} aria-label={group.label}>
          <h3 className="hm-lead-label">{group.label}</h3>
          <div className="hm-lead-grid">
            {group.sectors.map((sector) => <SectorPanel key={sector.name} sector={sector} themeId={themeIds.get(sector.name)} onZoom={onZoom} />)}
          </div>
        </section>
      ))}
    </div>
  );
}
