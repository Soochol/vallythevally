import { useQuery } from "@tanstack/react-query";
import { useId, useMemo } from "react";
import { fetchNewsArticle } from "../../api/directNews";
import type { StockStoryArticle } from "../../api/generated/StockStoryArticle";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { ErrorState, Skeleton } from "../overlay/State";
import { NewsBody } from "./NewsBody";
import { sanitizeNewsHtml } from "./sanitizeNewsHtml";
import "./articleDialog.css";

const ARTICLE_STALE_MS = 5 * 60_000;

export interface OpenArticle {
  readonly title: string;
  readonly from: string;
  readonly article: StockStoryArticle;
}

export function ArticleDialog({ title, from, article, onClose }: OpenArticle & { readonly onClose: () => void }) {
  const titleId = useId();
  const query = useQuery({
    queryKey: ["news", "linked-article", article.date, article.seq, article.pressCode, article.categoryCode],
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
      <div className="news-article-dialog">
        <p className="news-article-from">{from}</p>
        {query.isPending ? <Skeleton label="기사를 불러오는 중" rows={4} /> : query.isError ? <ErrorState message="기사를 불러오지 못했습니다" retry={() => void query.refetch()} /> : <NewsBody nodes={nodes} />}
      </div>
    </DialogFrame>
  );
}
