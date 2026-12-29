import { type CSSProperties, useId, useRef } from "react";
import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { LeadingSectorMember } from "../../api/generated/LeadingSectorMember";
import type { LeadingSectors as LeadingSectorsAnswer } from "../../api/generated/LeadingSectors";
import type { LeadingSectorStars } from "../../api/generated/LeadingSectorStars";
import { formatKrwCompact, formatPercent, formatPrice } from "../../lib/format";
import { rateSide } from "../../lib/heat/colors";
import { Popover } from "../../ui/Popover";
import { PopoverFrame } from "../overlay/PopoverFrame";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { Notice } from "../ui/Notice";
import { useTipOpening } from "../ui/useTipOpening";
import { koreanMonthDay, sectorsByNews, sectorTraded, shownMembers, slippedFromHigh, STAR_QUESTIONS, starCount } from "./leadingSectors";
import { useHoverPlate } from "./useHoverPlate";
import "./leadingSectors.css";

const STAR_PATH = "M12 2.6l2.9 5.9 6.5.95-4.7 4.6 1.1 6.5L12 17.5l-5.8 3.05 1.1-6.5-4.7-4.6 6.5-.95z";
const SILVER_ID = "hm-lead-silver";
const LONG_NAME_CHARS = 11;

function Star({ filled, order = 0 }: { filled: boolean; order?: number }) {
  return (
    <svg viewBox="0 0 24 24" className="hm-lead-star" data-filled={filled ? "" : undefined} style={{ "--star-order": order } as CSSProperties} aria-hidden="true">
      <path d={STAR_PATH} strokeLinejoin="round" {...(filled && { fill: `url(#${SILVER_ID})`, stroke: `url(#${SILVER_ID})` })} />
    </svg>
  );
}

function SilverFill() {
  return (
    <svg className="hm-lead-silver" width="0" height="0" aria-hidden="true">
      <defs>
        <linearGradient id={SILVER_ID} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="var(--text)" />
          <stop offset="1" stopColor="var(--text)" stopOpacity="0.55" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function SectorStars({ name, stars }: { name: string; stars: LeadingSectorStars }) {
  const button = useRef<HTMLButtonElement>(null);
  const { open, close, triggerProps } = useTipOpening(button);
  const id = useId();
  const count = starCount(stars);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="hm-lead-stars"
        aria-label={`${name} 호재 별 다섯 개 가운데 ${count}개, 이유 보기`}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        {...triggerProps}
      >
        {STAR_QUESTIONS.map(([key], index) => <Star key={key} filled={index < count} order={index} />)}
      </button>
      {open && (
        <Popover id={id} role="tooltip" className="hm-lead-why" anchor={button} focus={false} restoreFocus={false} blockChartKeys={false} consumeOutside={false} onClose={close}>
          <PopoverFrame>
            <ul className="hm-lead-why-list">
              {STAR_QUESTIONS.map(([key, label]) => (
                <li key={key} data-met={stars[key].met ? "" : undefined}>
                  <Star filled={stars[key].met} />
                  <b>{label}</b>
                  <span>{stars[key].reason}</span>
                </li>
              ))}
            </ul>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}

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
  answer: LeadingSectorsAnswer | undefined;
  failed: boolean;
  themeIds: ReadonlyMap<string, string>;
  onRetry(): void;
  onZoom(themeId: string): void;
}

export function LeadingSectors({ answer, failed, themeIds, onRetry, onZoom }: Props) {
  if (answer === undefined) {
    return failed ? <ErrorState message="주도섹터를 받지 못했습니다" retry={onRetry} /> : <Skeleton label="주도섹터를 불러오는 중" shape="row" retry={onRetry} />;
  }
  const day = answer.latest;
  if (day === null) return <EmptyState title="주도섹터 분석이 아직 없습니다">장중 고가가 8% 이상 오른 종목이 세 개 넘게 모이고 호재가 있는 섹터를 보입니다</EmptyState>;
  if (day.sectors.length === 0) return <EmptyState title={`${koreanMonthDay(day.date)}에는 주도섹터가 없습니다`} />;
  const { sameDay, earlier } = sectorsByNews(day);
  const groups = [
    { label: answer.isToday ? "오늘 나온 소식" : "당일 나온 소식", sectors: sameDay },
    { label: "3주 안에 나온 소식", sectors: earlier },
  ].filter((group) => group.sectors.length > 0);
  return (
    <div className="hm-lead">
      <SilverFill />
      {failed && <Notice tone="warning" action={{ label: "다시 시도", onClick: onRetry }}>주도섹터를 받지 못해 마지막으로 받은 내용을 보이고 있습니다</Notice>}
      {!answer.isToday && <p className="hm-lead-date">{koreanMonthDay(day.date)} 분석입니다</p>}
      {groups.map((group) => (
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
