import { useState } from "react";
import { formatPercent } from "../../lib/format";
import { rateSide } from "../../lib/heat/colors";
import { ArticleDialog, type OpenArticle } from "../news/ArticleDialog";
import { averageRate, koreanMonthDay, risingCount, type SectorNews, type ShownSector } from "./leadingSectors";

function NewsLink({ news: { article, summary, press, date } }: { news: SectorNews }) {
  const [open, setOpen] = useState<OpenArticle | null>(null);
  if (article.kind === "web") return <a href={article.url} target="_blank" rel="noopener noreferrer">{summary}</a>;
  return (
    <>
      <button type="button" className="hm-lead-article" onClick={() => setOpen({ title: summary, from: `${press} · ${koreanMonthDay(date)}`, article: article.article })}>{summary}</button>
      {open !== null && <ArticleDialog {...open} onClose={() => setOpen(null)} />}
    </>
  );
}

function Strength({ members }: Pick<ShownSector, "members">) {
  const average = averageRate(members);
  return (
    <p className="hm-lead-strength">
      평균 <span className="hm-lead-row-rate" data-side={rateSide(average)}>{formatPercent(average)}</span>, {members.length}종목 중 {risingCount(members)}종목 상승
    </p>
  );
}

export function SectorNewsLine({ sector: { members, stars, news } }: { sector: ShownSector }) {
  return (
    <div className="hm-lead-news">
      {stars === null && <Strength members={members} />}
      {news === null ? <p className="hm-lead-summary" data-checking="">이유 확인 중</p> : (
        <p className="hm-lead-summary">
          {news.label !== null && <span className="hm-lead-news-day">{news.label} </span>}
          <NewsLink news={news} />
        </p>
      )}
    </div>
  );
}
