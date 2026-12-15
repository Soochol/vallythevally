import { type RefObject, useEffect, useRef, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import { hasDraggedSymbol, readDraggedSymbol, type SymbolDragPayload, useSymbolDragStore } from "../../stores/symbolDrag";

export function useTapeCellDrop(
  ref: RefObject<HTMLElement | null>,
  windowId: WindowId,
  index: number,
  onDrop: (payload: SymbolDragPayload) => void,
): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef(onDrop);
  latest.current = onDrop;

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const accepts = (transfer: DataTransfer | null): boolean => {
      const active = useSymbolDragStore.getState().payload;
      if (active !== null) return !(active.sourceWindow === windowId && active.cell?.index === index);
      return hasDraggedSymbol(transfer);
    };
    const onDragOver = (event: DragEvent) => {
      if (!accepts(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      const store = useSymbolDragStore.getState();
      if (store.target?.windowId === windowId) store.setTarget(null);
      setOver(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (!element.contains(event.relatedTarget as Node | null)) setOver(false);
    };
    const onDropEvent = (event: DragEvent) => {
      if (!accepts(event.dataTransfer)) return;
      const payload = readDraggedSymbol(event.dataTransfer);
      if (!payload) return;
      event.preventDefault();
      event.stopPropagation();
      setOver(false);
      latest.current(payload);
      useSymbolDragStore.getState().end();
    };
    element.addEventListener("dragover", onDragOver);
    element.addEventListener("dragleave", onDragLeave);
    element.addEventListener("drop", onDropEvent);
    return () => {
      element.removeEventListener("dragover", onDragOver);
      element.removeEventListener("dragleave", onDragLeave);
      element.removeEventListener("drop", onDropEvent);
    };
  }, [ref, windowId, index]);

  useEffect(() => {
    const clear = () => setOver(false);
    return useSymbolDragStore.subscribe((state, previous) => {
      if (previous.payload !== null && state.payload === null) clear();
    });
  }, []);

  return over;
}
