import { type ComponentProps, lazy, Suspense, useState } from "react";
import type { IndicatorDetailPanel } from "./IndicatorDetailPanel";

let loaded: typeof IndicatorDetailPanel | null = null;

export const loadIndicatorDetail = () => import("./IndicatorDetailPanel").then((module) => (loaded = module.IndicatorDetailPanel));

const Deferred = lazy(() => loadIndicatorDetail().then((Detail) => ({ default: Detail })));

export function IndicatorDetail(props: ComponentProps<typeof IndicatorDetailPanel>) {
  const [Detail] = useState(() => loaded ?? Deferred);
  return <Suspense fallback={null}><Detail {...props} /></Suspense>;
}
