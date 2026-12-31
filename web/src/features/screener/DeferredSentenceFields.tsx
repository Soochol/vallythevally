import { type ComponentProps, lazy, Suspense, useState } from "react";
import { loadScreenPart, ScreenPartBoundary, ScreenPartFailure } from "../shell/screenPart";
import type { ConditionRows } from "./ConditionRows";
import type { SentenceFields } from "./SentenceFields";

let loaded: typeof SentenceFields | null = null;
let loadedRows: typeof ConditionRows | null = null;

const loadSentenceFields = () => import("./SentenceFields").then((module) => (loaded = module.SentenceFields));
const loadConditionRows = () => import("./ConditionRows").then((module) => (loadedRows = module.ConditionRows));

const Deferred = lazy(async () => ({ default: await loadScreenPart(loadSentenceFields) }));
const DeferredRows = lazy(async () => ({ default: await loadScreenPart(loadConditionRows) }));

export async function preloadSentenceFields(): Promise<void> {
  await Promise.all([loadSentenceFields(), loadConditionRows()]);
}

export function DeferredSentenceFields(props: ComponentProps<typeof SentenceFields>) {
  const [Fields] = useState(() => loaded ?? Deferred);
  return (
    <ScreenPartBoundary fallback={<ScreenPartFailure />}>
      <Suspense fallback={null}><Fields {...props} /></Suspense>
    </ScreenPartBoundary>
  );
}

export function DeferredConditionRows(props: ComponentProps<typeof ConditionRows>) {
  const [Rows] = useState(() => loadedRows ?? DeferredRows);
  return (
    <ScreenPartBoundary fallback={<ScreenPartFailure />}>
      <Suspense fallback={null}><Rows {...props} /></Suspense>
    </ScreenPartBoundary>
  );
}
