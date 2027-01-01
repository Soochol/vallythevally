import { useState } from "react";
import type { StockStory } from "../../api/generated/StockStory";
import { passVisitorGate } from "../../stores/visitorGate";
import { ArticleDialog, type OpenArticle } from "../news/ArticleDialog";
import { sourceName, sourcesOf } from "./stockPageModel";

export function StorySources({ story, ids }: { readonly story: StockStory; readonly ids: readonly string[] }) {
  const [open, setOpen] = useState<OpenArticle | null>(null);
  const sources = sourcesOf(story, ids);
  if (sources.length === 0) return null;
  return (
    <p className="stock-sources">
      {sources.map((source) => {
        const { article } = source;
        const name = sourceName(source, story.date);
        return article === null ? <span key={source.id}>{name}</span> : (
          <button key={source.id} type="button" aria-label={`${name} ${source.label}`} onClick={() => { if (passVisitorGate("community")) setOpen({ title: source.label, from: name, article }); }}>{name}</button>
        );
      })}
      {open !== null && <ArticleDialog {...open} onClose={() => setOpen(null)} />}
    </p>
  );
}
