import { useState } from "react";
import type { MarketBreadthToday } from "../../../api/generated/MarketBreadthToday";
import { TipDrop } from "../../overlay/TipDrop";
import { formatCount } from "../marketFormat";
import { bandsOf, type RateBand, upDownOf } from "./breadthStories";

const COUNT_ROOM = 0.03;
const RANGE_ROOM = 0.045;
const STRONGEST = 4;

const spokenOf = (band: RateBand, limitUp: string | null): string =>
  `${band.spoken} ${formatCount(band.count)}개${band.tone === "up" && band.step === STRONGEST && limitUp !== null ? ` · 상한가 ${limitUp}` : ""}`;

export function BreadthBand({ today, limitUp }: { readonly today: MarketBreadthToday; readonly limitUp: string | null }) {
  const [pointed, setPointed] = useState<{ readonly part: HTMLElement; readonly band: RateBand } | null>(null);
  const { up, down, total } = upDownOf(today.counts);
  const bands = bandsOf(today.counts);
  const columns = bands.map(({ count }) => `minmax(0, ${count}fr)`).join(" ");
  const shareOf = (count: number): number => count / Math.max(1, total);
  const percentOf = (count: number): string => `${Math.round(shareOf(count) * 100)}%`;
  const leave = () => setPointed(null);

  return (
    <div className="bd-breadth" data-testid="breadth-band">
      <p className="bd-sum">
        <span>
          <b className="num" data-tone="down">{percentOf(down)}</b>
          내린 종목 {formatCount(down)}
        </span>
        <span>
          오른 종목 {formatCount(up)}
          <b className="num" data-tone="up">{percentOf(up)}</b>
        </span>
      </p>
      <ol className="bd-band num" aria-label="등락률 구간별 종목 수" style={{ gridTemplateColumns: columns }} onPointerLeave={leave}>
        {bands.map((band) => (
          <li
            key={band.range}
            data-tone={band.tone}
            data-step={band.step}
            tabIndex={0}
            aria-label={spokenOf(band, limitUp)}
            onPointerEnter={(event) => setPointed({ part: event.currentTarget, band })}
            onFocus={(event) => {
              if (event.currentTarget.matches(":focus-visible")) setPointed({ part: event.currentTarget, band });
            }}
            onBlur={leave}
          >
            {shareOf(band.count) >= COUNT_ROOM && formatCount(band.count)}
          </li>
        ))}
      </ol>
      <div className="bd-scale" aria-hidden="true" style={{ gridTemplateColumns: columns }}>
        {bands.map((band) => (
          <span key={band.range}>{shareOf(band.count) >= RANGE_ROOM && band.range}</span>
        ))}
      </div>
      {pointed !== null && (
        <TipDrop anchor={() => pointed.part.getBoundingClientRect()} placement="top-center" role="tooltip" contentKey="breadth-band" testId="breadth-band-tip">
          {spokenOf(pointed.band, limitUp)}
        </TipDrop>
      )}
    </div>
  );
}
