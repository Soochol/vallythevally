import { type CSSProperties, type MouseEvent, type PointerEvent, useCallback, useMemo, useRef } from "react";
import { useSearchParams } from "react-router";
import type { LeadingSector } from "../../api/generated/LeadingSector";
import type { LeadingSectorMember } from "../../api/generated/LeadingSectorMember";
import type { LeadingSectors } from "../../api/generated/LeadingSectors";
import { formatKrwCompact, formatPercent, formatPrice } from "../../lib/format";
import { rateFill, rateSide } from "../../lib/heat/colors";
import { fitTileText, rateSlotOf, type TextWidth, type TileTextSizes } from "../../lib/heat/tileFit";
import type { SymbolPack } from "../../lib/watchPacks";
import { TipRow, TipTitle } from "../overlay/TipContent";
import { usePointerTip } from "../overlay/usePointerTip";
import { useSendSymbol } from "../pages/sendSymbol";
import { arrange } from "./arrange";
import { cardRows, koreanMonthDay, type NewsGroup, sectorTraded, shownMembers, slippedFromHigh, STAR_QUESTIONS } from "./leadingSectors";
import { SectorStars, Star } from "./SectorStars";
import { ThemeWatchButton, useThemeWatchContextMenu } from "./ThemeWatchMenu";
import { DEFAULT_RANGE } from "./settings";
import type { TileRect } from "./treemap";
import { useElementSize } from "./useElementSize";
import { useHoverPlate } from "./useHoverPlate";
import { useTileTextWidth } from "./useTileTextWidth";

const SECTOR_PARAM = "sector";
const NARROWEST_CARD = 250;
const CARD_GAP = 8;
const TILE_GAP = 3;
const LARGEST_NAME = 20;
const DAILY_LIMIT_RATE = 30;
const LEAD_ROW_WEIGHT = 1.2;
const EARLIER_ROW_WEIGHT = 0.85;

const tileSizes = (rect: TileRect): TileTextSizes => {
  const name = Math.min(LARGEST_NAME, Math.max(11, Math.round(Math.sqrt(rect.w * rect.h) / 7)));
  return { name, rate: Math.max(11, Math.round(name * 0.86)) };
};

function MemberTile({ member, rect, widthOf }: { member: LeadingSectorMember; rect: TileRect; widthOf: TextWidth }) {
  const rate = formatPercent(member.changeRate);
  const w = rect.w - TILE_GAP;
  const h = rect.h - TILE_GAP;
  const fitted = fitTileText(member.name, rateSlotOf(rate), w, h, tileSizes(rect), widthOf);
  return (
    <li aria-label={`${member.name} ${rate}`} style={{ left: rect.x, top: rect.y }}>
      <span className="hm-lead-tile" data-code={member.symbol} data-side={rateSide(member.changeRate)} style={{ width: w, height: h, backgroundColor: rateFill(member.changeRate, DEFAULT_RANGE) }}>
        {fitted && (
          <>
            <b style={{ fontSize: `${fitted.nameSize}px` }}>{fitted.lines.map((line, index) => <span key={index}>{line}</span>)}</b>
            {fitted.rateSize !== null && <span style={{ fontSize: `${fitted.rateSize}px` }}>{rate}</span>}
          </>
        )}
      </span>
    </li>
  );
}

function useMemberTip(members: readonly LeadingSectorMember[]) {
  const { tip, showTip, hideTip } = usePointerTip();
  const byCode = useMemo(() => new Map(members.map((member) => [member.symbol, member])), [members]);
  const showMember = (event: PointerEvent<HTMLElement>) => {
    const member = byCode.get((event.target as Element).closest<HTMLElement>("[data-code]")?.dataset.code ?? "");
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
  };
  return { tip, showMember, hideTip };
}

function MemberTiles({ members }: { members: readonly LeadingSectorMember[] }) {
  const box = useRef<HTMLUListElement>(null);
  const size = useElementSize(box);
  const widthOf = useTileTextWidth();
  const { tip, showMember, hideTip } = useMemberTip(members);
  const rects = useMemo(
    () => arrange(members.map((member) => ({ code: member.symbol, ...member })), "even", "traded", size.w + TILE_GAP, size.h + TILE_GAP).rects,
    [members, size.w, size.h],
  );
  return (
    <>
      <ul ref={box} className="hm-lead-tiles" aria-label="종목" onPointerMove={showMember} onPointerLeave={hideTip}>
        {size.w > 0 && size.h > 0 && members.map((member) => {
          const rect = rects.get(member.symbol);
          return rect && <MemberTile key={member.symbol} member={member} rect={rect} widthOf={widthOf} />;
        })}
      </ul>
      {tip}
    </>
  );
}

const SectorTraded = ({ sector }: { sector: LeadingSector }) => <span className="hm-lead-traded">{formatKrwCompact(sectorTraded(sector), "short")}</span>;

const Summary = ({ sector }: { sector: LeadingSector }) => <p className="hm-lead-summary"><a href={sector.article.url} target="_blank" rel="noopener noreferrer">{sector.summary}</a></p>;

function SectorCard({ sector, selected, onSelect }: { sector: LeadingSector; selected: boolean; onSelect(name: string): void }) {
  const members = useMemo(() => shownMembers(sector.members), [sector.members]);
  const selectFromCard = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    if (event.currentTarget.contains(target) && !target.closest("a, button")) onSelect(sector.name);
  };
  return (
    <section className="hm-lead-sector" aria-label={sector.name} data-sector={sector.name} data-selected={selected ? "" : undefined} onClick={selectFromCard}>
      <header className="hm-lead-head">
        <h2 className="hm-lead-name page-part-title">
          <button type="button" aria-pressed={selected} onClick={() => onSelect(sector.name)}>{sector.name}</button>
        </h2>
        <SectorStars name={sector.name} stars={sector.stars} />
        <SectorTraded sector={sector} />
      </header>
      <Summary sector={sector} />
      <MemberTiles members={members} />
    </section>
  );
}

const barShare = (rate: number) => ({ "--bar-share": Math.min(Math.max(rate, 0) / DAILY_LIMIT_RATE, 1) }) as CSSProperties;

const strongestFirst = (members: readonly LeadingSectorMember[]) => [...members].sort((a, b) => b.changeRate - a.changeRate);

const packOf = ({ name, members }: LeadingSector): SymbolPack => ({ name, codes: strongestFirst(members).map((member) => member.symbol) });

function MemberBars({ members }: { members: readonly LeadingSectorMember[] }) {
  const send = useSendSymbol();
  const { plate, track } = useHoverPlate(".hm-lead-stock");
  const { tip, showMember, hideTip } = useMemberTip(members);
  const strongest = useMemo(() => strongestFirst(members), [members]);
  return (
    <div className="hm-theme-table">
      <div className="hm-lead-cols" aria-hidden="true">
        <span>종목 {members.length}</span>
        <span>고가까지</span>
        <span>등락률</span>
        <span>거래대금</span>
      </div>
      <div className="hm-row-plates" {...track}>
        <span ref={plate} className="hm-hover-plate" aria-hidden="true" />
        <ul aria-label="종목" onPointerMove={showMember} onPointerLeave={hideTip}>
          {strongest.map((member) => (
            <li key={member.symbol}>
              <button
                type="button"
                className="hm-lead-stock"
                data-opens-chart="press"
                data-code={member.symbol}
                aria-label={`${member.name} ${formatPercent(member.changeRate)}, 고가 ${formatPercent(member.highRate)}`}
                onClick={() => send({ code: member.symbol, name: member.name })}
              >
                <span className="hm-lead-stock-name">{member.name}</span>
                <span className="hm-lead-bar"><i data-part="high" style={barShare(member.highRate)} /><i data-part="now" style={barShare(member.changeRate)} /></span>
                <span className="hm-lead-row-rate" data-side={rateSide(member.changeRate)}>{formatPercent(member.changeRate)}</span>
                <span className="hm-lead-row-traded">{formatKrwCompact(member.tradedMillionWon, "short")}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {tip}
    </div>
  );
}

function SectorDetail({ sector }: { sector: LeadingSector }) {
  return (
    <section className="hm-theme-detail hm-lead-detail" aria-label={`${sector.name} 목록`}>
      <header className="hm-theme-head">
        <h2 className="hm-theme-title page-section-title">{sector.name}</h2>
        {slippedFromHigh(sector.members) && <span className="hm-lead-slipped">고가에서 밀림</span>}
        <SectorTraded sector={sector} />
      </header>
      <Summary sector={sector} />
      <ThemeWatchButton pack={packOf(sector)} />
      <ul className="hm-lead-why-list" aria-label="호재의 별">
        {STAR_QUESTIONS.map(([key, label]) => (
          <li key={key} data-met={sector.stars[key].met ? "" : undefined}>
            <Star filled={sector.stars[key].met} />
            <b>{label}</b>
            <span>{sector.stars[key].reason}</span>
          </li>
        ))}
      </ul>
      <MemberBars members={sector.members} />
    </section>
  );
}

const rowWeight = (groupIndex: number, rowIndex: number) => (groupIndex > 0 ? EARLIER_ROW_WEIGHT : rowIndex === 0 ? LEAD_ROW_WEIGHT : 1);
const growBy = (weight: number) => ({ "--grow": weight }) as CSSProperties;

export function LeadingSectorsBoard({ groups }: { groups: readonly NewsGroup[] }) {
  const board = useRef<HTMLDivElement>(null);
  const { w } = useElementSize(board);
  const [params, setParams] = useSearchParams();
  const sectors = groups.flatMap((group) => group.sectors);
  const shown = sectors.find((sector) => sector.name === params.get(SECTOR_PARAM)) ?? sectors[0];

  const select = useCallback((name: string) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.set(SECTOR_PARAM, name);
      return next;
    }, { replace: true });
  }, [setParams]);

  const watchMenu = useThemeWatchContextMenu({
    root: board,
    packAt: (target) => {
      const name = target.closest<HTMLElement>("[data-sector]")?.dataset.sector;
      const sector = sectors.find((candidate) => candidate.name === name);
      if (sector === undefined) return null;
      select(sector.name);
      return packOf(sector);
    },
  });

  return (
    <div className="hm-theme-stage">
      <div ref={board} className="hm-stage-map hm-lead-board" onContextMenu={watchMenu.onContextMenu}>
        {groups.map((group, groupIndex) => {
          const rows = cardRows(group.sectors, w, NARROWEST_CARD, CARD_GAP);
          return (
            <section key={group.label} className="hm-lead-group" aria-label={group.label} style={growBy(rows.reduce((sum, _, index) => sum + rowWeight(groupIndex, index), 0))}>
              {groupIndex > 0 && <h3 className="hm-lead-label">{group.label}</h3>}
              {rows.map((row, rowIndex) => (
                <div key={rowIndex} className="hm-lead-cards" data-lead={groupIndex === 0 && rowIndex === 0 ? "" : undefined} style={growBy(rowWeight(groupIndex, rowIndex))}>
                  {row.map((sector) => <SectorCard key={sector.name} sector={sector} selected={sector === shown} onSelect={select} />)}
                </div>
              ))}
            </section>
          );
        })}
      </div>
      {watchMenu.menu}
      {shown && <SectorDetail key={shown.name} sector={shown} />}
    </div>
  );
}

export function LeadingSectorsOverview({ answer }: { answer: LeadingSectors }) {
  const day = answer.latest;
  if (day === null || day.sectors.length === 0) return null;
  return (
    <section className="hm-overview" aria-label="주도섹터 요약">
      <div className="hm-overview-stats">
        <span>{koreanMonthDay(day.date)}{!answer.isToday && " 분석"}</span>
        <span>{day.sectors.length}개 섹터</span>
      </div>
    </section>
  );
}
