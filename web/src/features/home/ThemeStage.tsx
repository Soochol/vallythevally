import { useMemo, useState } from "react";
import { signedRate, toneOf } from "../market-page/marketFormat";
import { SymbolMark } from "../list/SymbolMark";
import { useOpenOrLogin, useSendSymbolOrLogin } from "../pages/openOrLogin";
import type { WatchDay } from "../watch/dayLine";
import { formatAmountWon } from "./homeStocks";
import { StoryChart } from "./StoryChart";
import { clockLabel, rateAtMinute, storyLine, storyLines } from "./storyLine";
import type { StoryStock, ThemeStory } from "./themeStories";

const SHORT_LIST = 6;

function ArrowMark() {
  return (
    <svg className="home-story-arrow" viewBox="0 0 22 10" aria-hidden="true">
      <path d="M1 5h19M16 1l4 4-4 4" />
    </svg>
  );
}

export function ThemeStage({ story, day, closeMinute }: { readonly story: ThemeStory; readonly day: WatchDay; readonly closeMinute: number }) {
  const open = useOpenOrLogin();
  const send = useSendSymbolOrLogin();
  const [hotCode, setHotCode] = useState<string | null>(null);
  const [allShown, setAllShown] = useState(false);
  const line = useMemo(() => storyLine(story.stocks, day, closeMinute, story.rate), [story, day, closeMinute]);
  const stockLines = useMemo(() => storyLines(story.stocks, day, closeMinute), [story, day, closeMinute]);
  const pointed = story.stocks.length > 1 ? story.stocks.find((stock) => stock.code === hotCode) : undefined;
  const hot: StoryStock | null = pointed !== undefined && (stockLines.get(pointed.code)?.length ?? 0) > 0 ? pointed : null;
  const rate = hot?.rate ?? story.rate;
  const shownLine = hot === null ? line : stockLines.get(hot.code)!;
  const articleRate = story.articleMinute === null ? null : rateAtMinute(shownLine, story.articleMinute);

  return (
    <article className="home-story" data-story={story.id}>
      <div className="home-story-meta">
        {story.name !== null && story.reason !== null && <strong>{story.name}</strong>}
        {story.press !== null && <span>{story.press}</span>}
        {story.stocks.length > 1 && <span>{story.stocks.length}종목</span>}
        <span>{formatAmountWon(story.amountWon)}</span>
        {story.sector !== null && (
          <button type="button" className="home-story-heatmap" onClick={(event) => open(`/heatmap?${new URLSearchParams({ view: "leading", sector: story.sector! })}`, event.currentTarget)}>
            히트맵에서 보기
          </button>
        )}
      </div>
      <h3 className="home-story-title" data-long={story.sector !== null}>
        {story.reason ?? story.name}
      </h3>
      <p className="home-story-rate num">
        {articleRate !== null && story.articleMinute !== null && (
          <>
            <small>{clockLabel(story.articleMinute)}</small>
            <span data-tone={toneOf(articleRate)}>{signedRate(articleRate)}</span>
            <ArrowMark />
          </>
        )}
        <b data-tone={toneOf(rate)}>{signedRate(rate)}</b>
        {hot !== null && <small>{hot.name}</small>}
      </p>
      {line.length > 1 && <StoryChart line={line} stocks={story.stocks} stockLines={stockLines} rate={story.rate} hot={hot} articleMinute={story.articleMinute} closeMinute={closeMinute} />}
      <ul className="home-story-stocks" aria-label="종목" data-all={allShown} onPointerLeave={() => setHotCode(null)}>
        {story.stocks.map((stock) => (
          <li key={stock.code}>
            <button
              type="button"
              data-home-symbol={stock.code}
              data-opens-chart=""
              onPointerEnter={(event) => event.pointerType !== "touch" && setHotCode(stock.code)}
              onClick={(event) => send({ code: stock.code, name: stock.name }, event.currentTarget)}
            >
              <SymbolMark code={stock.code} name={stock.name} size="list" />
              <span className="home-story-stock">
                <span>{stock.name}</span>
                <small className="num">{formatAmountWon(stock.amountWon)}</small>
              </span>
              <b className="num" data-tone={toneOf(stock.rate)}>
                {signedRate(stock.rate)}
              </b>
            </button>
          </li>
        ))}
      </ul>
      {story.stocks.length > SHORT_LIST && !allShown && (
        <button type="button" className="home-story-more" onClick={() => setAllShown(true)}>
          {story.stocks.length - SHORT_LIST}종목 더
        </button>
      )}
    </article>
  );
}
