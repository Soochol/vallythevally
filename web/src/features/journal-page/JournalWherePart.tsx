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
  readonly legend: ReactNode;
  readonly note?: ReactNode;
}

export function JournalWherePart<V extends string>({ id, title, conclusion, table, hits, views, plotRef, plot, legend, note }: Props<V>) {
  return (
    <article className="jrn-part" data-testid={`journal-where-${id}-card`}>
      <div className="jrn-part-lead">
        <h3 className="page-section-title">{title}</h3>
        <ConclusionText segments={conclusion} testId={`journal-where-${id}-conclusion`} />
        {note}
        {table}
        {hits}
      </div>
      <div className="jrn-part-graph">
        <div className="jrn-part-views">
          {views !== undefined && <Segmented label={views.label} mode="pressed" size="sm" value={views.value} options={views.options} onChange={views.onChange} />}
        </div>
        <div ref={plotRef} className="jrn-v2-plot">
          {plot ?? <div className="jrn-v2-empty">표시할 거래가 없습니다</div>}
        </div>
        <div className="jrn-v2-legend">{legend}</div>
      </div>
    </article>
  );
}
