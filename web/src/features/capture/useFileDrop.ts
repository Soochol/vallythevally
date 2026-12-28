import { type RefObject, useEffect, useEffectEvent, useState } from "react";
import { fileOf } from "./chatPicture";

const DROP_AREA = ".ch-root";

export function useFileDrop(inside: RefObject<HTMLElement | null>, enabled: boolean, onFile: (file: File) => void): boolean {
  const [over, setOver] = useState(false);
  const drop = useEffectEvent(onFile);

  useEffect(() => {
    const area = inside.current?.closest<HTMLElement>(DROP_AREA);
    if (!enabled || !area) return;
    const listening = new AbortController();
    const { signal } = listening;
    const carriesFile = (event: DragEvent) => event.dataTransfer?.types.includes("Files") === true;
    area.addEventListener("dragover", (event) => {
      if (!carriesFile(event)) return;
      event.preventDefault();
      setOver(true);
    }, { signal });
    area.addEventListener("dragleave", (event) => {
      if (!(event.relatedTarget instanceof Node && area.contains(event.relatedTarget))) setOver(false);
    }, { signal });
    area.addEventListener("drop", (event) => {
      if (!carriesFile(event)) return;
      event.preventDefault();
      setOver(false);
      const file = fileOf(event.dataTransfer!);
      if (file !== null) drop(file);
    }, { signal });
    return () => {
      listening.abort();
      setOver(false);
    };
  }, [enabled, inside]);

  return over;
}
