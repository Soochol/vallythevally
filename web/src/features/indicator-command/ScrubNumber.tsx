import { useEffect, useRef } from "react";
import { attachValueScrub } from "../../chart/indicators/valueScrub";
import type { WindowId } from "../../layout/kinds";
import { indicatorScrub } from "./scrub";

export function ScrubNumber({ cellId, id, field, label, text, onOpen }: {
  cellId: WindowId;
  id: string;
  field: string;
  label: string;
  text: string;
  onOpen(): void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => attachValueScrub(button.current!, indicatorScrub(cellId, id, field)), [cellId, id, field]);
  return <button ref={button} type="button" className="ia-number" aria-label={label} onClick={(event) => { event.stopPropagation(); onOpen(); }}>{text}</button>;
}
