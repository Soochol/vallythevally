import { useQuery } from "@tanstack/react-query";
import { useMemo, useRef } from "react";
import { fetchBarsPage } from "../../api/bars";
import type { Bar } from "../../api/generated/Bar";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { kstDateOf } from "../../chart/barJump";
import { direction } from "../../lib/format";
import { useInView } from "../market-page/useInView";
import { type DayPoint, rateAt, rowRise, strokePath } from "../watch/dayLine";
import { dayPointsOf, formatNewsTime, nextDayUnixSec, timeShare } from "./newsModel";
import type { NewsStory } from "./newsStories";

const DAY_BARS = 160;
const REFRESH_MS = 60_000;
const NO_BARS: readonly Bar[] = [];

const topOf = (rate: number): string => `${50 - rowRise(rate) * 46}%`;

function dotTop(points: readonly DayPoint[], x: number): string {
  return topOf(rateAt(points, x) ?? points[0]!.rate);
}

interface Props {
  readonly symbol: SymbolCode;
  readonly date: KstDate;
  readonly previousClose: number;
  readonly live: boolean;
  readonly stories: readonly NewsStory[];
  readonly hotId: string | null;
  onHot(id: string | null): void;
  onPick(story: NewsStory): void;
}

export function NewsDayLine({ symbol, date, previousClose, live, stories, hotId, onHot, onPick }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const seen = useInView(box);
  const query = useQuery({
    queryKey: ["news", "day-line", symbol, date],
    queryFn: async ({ signal }) => {
      const page = await fetchBarsPage({ symbol, venue: "combined", period: "5m", before: nextDayUnixSec(date), limit: DAY_BARS }, signal);
      const bars = page.current === null ? page.bars : [...page.bars.filter((bar) => bar.t < page.current!.t), page.current];
      return bars.filter((bar) => kstDateOf(bar.t) === date);
    },
    enabled: seen,
    staleTime: live ? REFRESH_MS : Infinity,
    refetchInterval: live ? REFRESH_MS : false,
  });
  const points = useMemo(() => dayPointsOf(query.data ?? NO_BARS, previousClose), [query.data, previousClose]);
  const last = points.at(-1);
  return (
    <div ref={box} className="news-line" data-testid="news-day-line">
      {last !== undefined && (
        <>
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path className="news-line-base" d="M0 50H100" />
            <path className="news-line-stroke" data-tone={direction(last.rate)} d={strokePath(points, rowRise)} />
          </svg>
          {stories.map((story) => {
            const x = timeShare(story.head.time);
            return (
              <button
                key={story.head.id}
                type="button"
                className="news-dot"
                tabIndex={-1}
                aria-label={`${formatNewsTime(story.head.time)} ${story.head.title}`}
                title={`${formatNewsTime(story.head.time)} ${story.head.title}`}
                data-hot={hotId === story.head.id || undefined}
                style={{ left: `${x * 100}%`, top: dotTop(points, x) }}
                onPointerEnter={() => onHot(story.head.id)}
                onPointerLeave={() => onHot(null)}
                onClick={() => onPick(story)}
              />
            );
          })}
        </>
      )}
    </div>
  );
}
