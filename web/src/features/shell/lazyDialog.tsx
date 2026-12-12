import { type ComponentType, lazy, Suspense } from "react";
import { type Dialog, useSelectionStore } from "../../stores/selection";

type DialogKind = Dialog["kind"];

export function lazyDialog(kind: DialogKind, load: () => Promise<ComponentType>): ComponentType {
  const Body = lazy(async () => ({ default: await load() }));
  return function LazyDialog() {
    const open = useSelectionStore((s) => s.dialog?.kind === kind);
    return open ? (
      <Suspense fallback={null}>
        <Body />
      </Suspense>
    ) : null;
  };
}
