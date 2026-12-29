import type { ReactNode, Ref } from "react";
import { Segmented } from "../ui/Segmented";
import { ConclusionText } from "./ConclusionText";
import type { WhereConclusionSegment } from "./journalWhereModel";

export interface WherePartViews<V extends string> {
  readonly label: string;
  readonly value: V;
  readonly options: readonly { readonly value: V; readonly label: string }[];
  readonly onChange: (view: V) => void;
}

interface Props<V extends string> {
  readonly id: string;
  readonly title: string;
  readonly conclusion: readonly WhereConclusionSegment[];
  readonly table: ReactNode;
  readonly hits: ReactNode;
  readonly views?: WherePartViews<V>;
  readonly plotRef: Ref<HTMLDivElement>;
  readonly plot: ReactNode | null;
  readonly note?: ReactNode;
  readonly hint?: string;
}

export function JournalWherePart<V extends string>({ id, title, conclusion, table, hits, views, plotRef, plot, note, hint }: Props<V>) {
  return (
    <article className="jrn-part" data-testid={`journal-where-${id}-card`}>
      <h3 className="page-part-title" title={hint} data-hover-tooltip={hint === undefined ? undefined : ""}>{title}</h3>
      <div className="jrn-part-top">
        <ConclusionText segments={conclusion} testId={`journal-where-${id}-conclusion`} />
        {views !== undefined && <Segmented label={views.label} mode="pressed" size="sm" value={views.value} options={views.options} onChange={views.onChange} />}
      </div>
      <div className="jrn-part-lead">
        {note}
        {table}
        {hits}
      </div>
      <div ref={plotRef} className="jrn-part-graph jrn-v2-plot">
        {plot ?? <div className="jrn-v2-empty">표시할 거래가 없습니다</div>}
      </div>
    </article>
  );
}
