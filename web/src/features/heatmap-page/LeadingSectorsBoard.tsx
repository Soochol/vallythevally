import { type CSSProperties, type MouseEvent, useCallback, useEffect, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { LeadingSectorMember } from "../../api/generated/LeadingSectorMember";
import type { LeadingSectors } from "../../api/generated/LeadingSectors";
import { formatKrwCompact, formatPercent, formatPrice } from "../../lib/format";
import { DEFAULT_COLOR_RANGE, needsStrongInk, rateFill, rateSide } from "../../lib/heat/colors";
import { fitTileText, rateSlotOf, type TextWidth, type TileTextSizes } from "../../lib/heat/tileFit";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { useSendSymbol } from "../pages/sendSymbol";
import { arrange } from "./arrange";
import { cardsPerRow, koreanMonthDay, type NewsGroup, sectorTraded, shownMembers, slippedFromHigh, STAR_QUESTIONS } from "./leadingSectors";
import { SectorStars, Star } from "./SectorStars";
import type { TileRect } from "./treemap";
import { useElementSize } from "./useElementSize";
import { useEscapeKey } from "./useEscapeKey";
import { useTileTextWidth } from "./useTileTextWidth";

const SECTOR_PARAM = "sector";
const NARROWEST_CARD = 300;
const CARD_GAP = 8;
const TILE_GAP = 3;

const tileSizes = (rect: TileRect, largest: number): TileTextSizes => {
  const name = Math.min(largest, Math.max(11, Math.round(Math.sqrt(rect.w * rect.h) / 7)));
  return { name, rate: Math.max(11, Math.round(name * 0.86)) };
};

interface MemberTileProps {
  member: LeadingSectorMember;
  rect: TileRect;
  largest: number;
  widthOf: TextWidth;
  onOpen?(member: LeadingSectorMember): void;
}

function MemberTile({ member, rect, largest, widthOf, onOpen }: MemberTileProps) {
  const rate = formatPercent(member.changeRate);
  const w = rect.w - TILE_GAP;
  const h = rect.h - TILE_GAP;
  const fitted = fitTileText(member.name, rateSlotOf(rate), w, h, tileSizes(rect, largest), widthOf);
  const label = `${member.name} ${rate}`;
  const look = {
    className: "hm-lead-tile",
    "data-code": member.symbol,
    "data-side": rateSide(member.changeRate),
    "data-strong": needsStrongInk(member.changeRate, DEFAULT_COLOR_RANGE),
    style: { width: w, height: h, backgroundColor: rateFill(member.changeRate, DEFAULT_COLOR_RANGE) },
  };
  const text = fitted && (
    <>
      <b style={{ fontSize: `${fitted.nameSize}px` }}>{fitted.lines.map((line, index) => <span key={index}>{line}</span>)}</b>
      {fitted.rateSize !== null && <span style={{ fontSize: `${fitted.rateSize}px` }}>{rate}</span>}
    </>
  );
  return (
    <li aria-label={label} style={{ left: rect.x, top: rect.y }}>
      {onOpen ? <button type="button" {...look} aria-label={label} data-opens-chart="press" onClick={() => onOpen(member)}>{text}</button> : <span {...look}>{text}</span>}
    </li>
  );
}

function MemberTiles({ members, largest, onOpen }: { members: readonly LeadingSectorMember[]; largest: number; onOpen?(member: LeadingSectorMember): void }) {
  const box = useRef<HTMLUListElement>(null);
  const size = useElementSize(box);
  const widthOf = useTileTextWidth();
  const { tip, showTip, hideTip } = usePointerTip();
  const byCode = useMemo(() => new Map(members.map((member) => [member.symbol, member])), [members]);
  const rects = useMemo(
    () => arrange(members.map((member) => ({ code: member.symbol, ...member })), "even", "traded", size.w + TILE_GAP, size.h + TILE_GAP).rects,
    [members, size.w, size.h],
  );
  return (
    <>
      <ul
        ref={box}
        className="hm-lead-tiles"
        aria-label="종목"
        onPointerMove={(event) => {
          const member = byCode.get((event.target as Element).closest<HTMLElement>(".hm-lead-tile")?.dataset.code ?? "");
          if (!member || event.pointerType === "touch") return hideTip();
          showTip(event, member.symbol, () => (
            <>
              <TipTitle>{member.name}</TipTitle>
              <TipRow name="현재가">{formatPrice(member.price, false)}</TipRow>
              <TipRow name="등락률" tone={rateSide(member.changeRate)}>{formatPercent(member.changeRate)}</TipRow>
              <TipRow name="고가" tone={rateSide(member.highRate)}>{formatPercent(member.highRate)}</TipRow>
              <TipRow name="거래대금">{formatKrwCompact(member.tradedMillionWon, "short")}</TipRow>
            </>
          ));
        }}
        onPointerLeave={hideTip}
      >
        {size.w > 0 && size.h > 0 && members.map((member) => {
          const rect = rects.get(member.symbol);
          return rect && <MemberTile key={member.symbol} member={member} rect={rect} largest={largest} widthOf={widthOf} onOpen={onOpen} />;
        })}
      </ul>
      {tip}
    </>
  );
}

function SectorFacts({ sector }: { sector: LeadingSector }) {
  return (
    <>
      {slippedFromHigh(sector.members) && <span className="hm-lead-slipped">고가에서 밀림</span>}
      <span className="hm-lead-traded">{formatKrwCompact(sectorTraded(sector), "short")}</span>
    </>
  );
}

const Summary = ({ sector }: { sector: LeadingSector }) => <p className="hm-lead-summary"><a href={sector.article.url} target="_blank" rel="noopener noreferrer">{sector.summary}</a></p>;

function SectorCard({ sector, onOpen }: { sector: LeadingSector; onOpen(name: string): void }) {
  const members = useMemo(() => shownMembers(sector.members), [sector.members]);
  const openFromCard = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (event.currentTarget.contains(target) && !target.closest("a, button")) onOpen(sector.name);
  };
  return (
    <section className="hm-lead-sector" aria-label={sector.name} onClick={openFromCard}>
      <header className="hm-lead-head">
        <h2 className="hm-lead-name page-part-title">
          <button type="button" data-sector={sector.name} aria-label={`${sector.name} 크게 보기`} onClick={() => onOpen(sector.name)}>{sector.name}</button>
        </h2>
        <SectorStars name={sector.name} stars={sector.stars} />
        <SectorFacts sector={sector} />
      </header>
      <Summary sector={sector} />
      <MemberTiles members={members} largest={20} />
    </section>
  );
}

function SectorDetail({ sector, onClose }: { sector: LeadingSector; onClose(): void }) {
  const back = useRef<HTMLButtonElement>(null);
  const send = useSendSymbol();
  useEffect(() => back.current?.focus({ preventScroll: true }), []);
  useEscapeKey(true, onClose);
  return (
    <section className="hm-lead-detail" aria-label={`${sector.name} 크게 보기`}>
      <header className="hm-lead-head">
        <button ref={back} type="button" className="btn" onClick={onClose}>전체 보기</button>
        <h2 className="hm-lead-name page-part-title">{sector.name}</h2>
        <SectorFacts sector={sector} />
      </header>
      <Summary sector={sector} />
      <ul className="hm-lead-reasons" aria-label="호재의 별">
        {STAR_QUESTIONS.map(([key, label]) => (
          <li key={key} data-met={sector.stars[key].met ? "" : undefined}>
            <b><Star filled={sector.stars[key].met} />{label}</b>
            <span>{sector.stars[key].reason}</span>
          </li>
        ))}
      </ul>
      <MemberTiles members={sector.members} largest={34} onOpen={(member) => send({ code: member.symbol, name: member.name })} />
    </section>
  );
}

export function LeadingSectorsBoard({ groups }: { groups: readonly NewsGroup[] }) {
  const board = useRef<HTMLDivElement>(null);
  const { w } = useElementSize(board);
  const [params, setParams] = useSearchParams();
  const openName = params.get(SECTOR_PARAM);
  const opened = groups.flatMap((group) => group.sectors).find((sector) => sector.name === openName);
  const closed = useRef<string | null>(null);

  const show = useCallback((name: string | null) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (name === null) next.delete(SECTOR_PARAM);
      else next.set(SECTOR_PARAM, name);
      return next;
    });
  }, [setParams]);
  const close = useCallback(() => show(null), [show]);

  useEffect(() => {
    if (opened) {
      closed.current = opened.name;
      return;
    }
    if (closed.current === null) return;
    board.current?.querySelector<HTMLElement>(`[data-sector="${CSS.escape(closed.current)}"]`)?.focus();
    closed.current = null;
  }, [opened]);

  return (
    <div ref={board} className="hm-lead-board">
      {opened ? <SectorDetail key={opened.name} sector={opened} onClose={close} /> : groups.map((group) => (
        <section key={group.label} className="hm-lead-group" aria-label={group.label}>
          <h3 className="hm-lead-label">{group.label}</h3>
          <div className="hm-lead-cards" style={{ "--per-row": cardsPerRow(group.sectors.length, w, NARROWEST_CARD, CARD_GAP) } as CSSProperties}>
            {group.sectors.map((sector) => <SectorCard key={sector.name} sector={sector} onOpen={show} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

export function LeadingSectorsOverview({ answer }: { answer: LeadingSectors }) {
  const day = answer.latest;
  if (day === null || day.sectors.length === 0) return null;
  return (
    <section className="hm-overview" aria-label="주도섹터 요약">
      <p className="hm-headline">주도섹터</p>
      <div className="hm-overview-stats">
        <span>{koreanMonthDay(day.date)}{!answer.isToday && " 분석입니다"}</span>
        <span>{day.sectors.length}개 섹터</span>
      </div>
    </section>
  );
}
