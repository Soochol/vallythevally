import { type ComponentProps, lazy, Suspense, useState } from "react";
import { loadScreenPart, ScreenPartBoundary, ScreenPartFailure } from "../shell/screenPart";
import type { SentenceFields } from "./SentenceFields";

let loaded: typeof SentenceFields | null = null;

const loadSentenceFields = () => import("./SentenceFields").then((module) => (loaded = module.SentenceFields));

const Deferred = lazy(async () => ({ default: await loadScreenPart(loadSentenceFields) }));

export async function preloadSentenceFields(): Promise<void> {
  await loadSentenceFields();
}

export function DeferredSentenceFields(props: ComponentProps<typeof SentenceFields>) {
  const [Fields] = useState(() => loaded ?? Deferred);
  return (
    <ScreenPartBoundary fallback={<ScreenPartFailure />}>
      <Suspense fallback={null}><Fields {...props} /></Suspense>
    </ScreenPartBoundary>
  );
}
