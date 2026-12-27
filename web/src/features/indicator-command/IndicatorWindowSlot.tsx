import { type ComponentProps, lazy, Suspense, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import { useSelectionStore } from "../../stores/selection";
import type { IndicatorWindow } from "./IndicatorWindow";

let loaded: typeof IndicatorWindow | null = null;

export const loadIndicatorWindow = () => import("./IndicatorWindow").then((module) => (loaded = module.IndicatorWindow));

const Deferred = lazy(() => loadIndicatorWindow().then((Window) => ({ default: Window })));

function Loaded(props: ComponentProps<typeof IndicatorWindow>) {
  const [Window] = useState(() => loaded ?? Deferred);
  return <Suspense fallback={null}><Window {...props} /></Suspense>;
}

export function IndicatorWindowSlot({ cellId }: { cellId: WindowId }) {
  const open = useSelectionStore((s) => s.indicatorWindow?.cellId === cellId);
  return open ? <Loaded cellId={cellId} /> : null;
}
