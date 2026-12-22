import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useState } from "react";
import type { WindowId } from "../../layout/kinds";
import { hasDraggedSymbol, readDraggedSymbol, useSymbolDragStore } from "../../stores/symbolDrag";
import { dropOnTapeCell } from "./tapeGridActions";

export function useTapeCellDrop(ref: RefObject<HTMLElement | null>, windowId: WindowId, index: number): boolean {
  const queryClient = useQueryClient();
  const [over, setOver] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const accepts = (transfer: DataTransfer | null): boolean => {
      const active = useSymbolDragStore.getState().payload;
      if (active !== null) return !(active.sourceWindow === windowId && active.cell?.index === index);
      return hasDraggedSymbol(transfer);
    };
    const acceptDrag = (event: DragEvent) => {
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
      dropOnTapeCell(queryClient, windowId, index, payload);
      useSymbolDragStore.getState().end();
    };
    element.addEventListener("dragenter", acceptDrag);
    element.addEventListener("dragover", acceptDrag);
    element.addEventListener("dragleave", onDragLeave);
    element.addEventListener("drop", onDropEvent);
    return () => {
      element.removeEventListener("dragenter", acceptDrag);
      element.removeEventListener("dragover", acceptDrag);
      element.removeEventListener("dragleave", onDragLeave);
      element.removeEventListener("drop", onDropEvent);
    };
  }, [ref, queryClient, windowId, index]);

  useEffect(() => {
    const clear = () => setOver(false);
    return useSymbolDragStore.subscribe((state, previous) => {
      if (previous.payload !== null && state.payload === null) clear();
    });
  }, []);

  return over;
}
