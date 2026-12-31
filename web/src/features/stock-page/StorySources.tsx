import { useQuery } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { fetchNewsArticle } from "../../api/directNews";
import type { StockStory } from "../../api/generated/StockStory";
import type { StockStoryArticle } from "../../api/generated/StockStoryArticle";
import { passVisitorGate } from "../../stores/visitorGate";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { NewsBody } from "../news/NewsBody";
import { sanitizeNewsHtml } from "../news/sanitizeNewsHtml";
import { ErrorState, Skeleton } from "../overlay/State";
import { sourceName, sourcesOf } from "./stockPageModel";

const ARTICLE_STALE_MS = 5 * 60_000;

interface OpenArticle {
  readonly title: string;
  readonly from: string;
  readonly article: StockStoryArticle;
}

function ArticleDialog({ title, from, article, onClose }: OpenArticle & { readonly onClose: () => void }) {
  const titleId = useId();
  const query = useQuery({
    queryKey: ["stock-page", "article", article.date, article.seq, article.pressCode, article.categoryCode],
    queryFn: async ({ signal }) => {
      const result = await fetchNewsArticle(article, signal);
      if (!result.ok) throw new Error("article unavailable");
      return result.data;
    },
    staleTime: ARTICLE_STALE_MS,
  });
  const nodes = useMemo(() => (query.data === undefined ? [] : sanitizeNewsHtml(query.data.bodyHtml)), [query.data]);
  return (
    <DialogFrame solid labelledBy={titleId} width="w-[min(680px,calc(100vw-32px))]" onClose={onClose}>
      <div className="ui-dialog-head">
        <h2 id={titleId} className="min-w-0 flex-1 text-m font-[600]">{title}</h2>
        <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}><CloseIcon size={16} /></button>
      </div>
      <div className="stock-article">
        <p className="stock-note">{from}</p>
        {query.isPending ? <Skeleton label="기사를 불러오는 중" rows={4} /> : query.isError ? <ErrorState message="기사를 불러오지 못했습니다" retry={() => void query.refetch()} /> : <NewsBody nodes={nodes} />}
      </div>
    </DialogFrame>
  );
}

export function StorySources({ story, ids }: { readonly story: StockStory; readonly ids: readonly string[] }) {
  const [open, setOpen] = useState<OpenArticle | null>(null);
  const sources = sourcesOf(story, ids);
  if (sources.length === 0) return null;
  return (
    <p className="stock-sources">
      {sources.map((source) => {
        const { article } = source;
        const name = sourceName(source);
        return article === null ? <span key={source.id}>{name}</span> : (
          <button key={source.id} type="button" aria-label={`${name} ${source.label}`} onClick={() => { if (passVisitorGate("community")) setOpen({ title: source.label, from: name, article }); }}>{name}</button>
        );
      })}
      {open !== null && <ArticleDialog {...open} onClose={() => setOpen(null)} />}
    </p>
  );
}
