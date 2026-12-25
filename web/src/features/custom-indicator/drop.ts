import type { Accepts } from "./code/accepts";
import { entryOfSnippet, planChartDrop, type SnippetPlan } from "./code/snippet";
import { SNIPPET_MIME } from "./dictionary/types";

export function dropOnChart(source: string, data: Pick<DataTransfer, "getData">, accepts: Accepts): SnippetPlan | null {
  const entry = entryOfSnippet(data.getData(SNIPPET_MIME));
  return entry ? planChartDrop(source, entry, accepts) : null;
}
