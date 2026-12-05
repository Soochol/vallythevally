import { useLayoutEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useViOnset } from "./useViOnset";

export function ViOnsetMark({ code }: { code: SymbolCode }) {
  const onset = useViOnset(code);
  const marker = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    marker.current?.parentElement?.toggleAttribute("data-vi-onset", onset);
  }, [onset]);
  return <i ref={marker} hidden />;
}
