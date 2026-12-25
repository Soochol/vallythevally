import { type ComponentProps, lazy, useState } from "react";
import type { IndicatorAddPanel } from "./IndicatorAddPanel";

let loaded: typeof IndicatorAddPanel | null = null;

export const loadIndicatorAdd = () => import("./IndicatorAddPanel").then((module) => (loaded = module.IndicatorAddPanel));

const Deferred = lazy(() => loadIndicatorAdd().then((Panel) => ({ default: Panel })));

export function IndicatorAdd(props: ComponentProps<typeof IndicatorAddPanel>) {
  const [Panel] = useState(() => loaded ?? Deferred);
  return <Panel {...props} />;
}
