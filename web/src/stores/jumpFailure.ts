import { create } from "zustand";
import type { WindowId } from "../layout/kinds";

export const JUMP_FAILURE_MS = 6000;

interface JumpFailure {
  readonly text: string;
}

const useJumpFailureStore = create<{ readonly byCell: ReadonlyMap<WindowId, JumpFailure> }>()(() => ({ byCell: new Map() }));

function put(cellId: WindowId, failure: JumpFailure | null): void {
  const byCell = new Map(useJumpFailureStore.getState().byCell);
  if (failure === null) byCell.delete(cellId);
  else byCell.set(cellId, failure);
  useJumpFailureStore.setState({ byCell });
}

export const jumpFailureText = (cellId: WindowId): string | null => useJumpFailureStore.getState().byCell.get(cellId)?.text ?? null;

export const useJumpFailureText = (cellId: WindowId): string | null => useJumpFailureStore((s) => s.byCell.get(cellId)?.text ?? null);

export function clearJumpFailure(cellId: WindowId): void {
  if (useJumpFailureStore.getState().byCell.has(cellId)) put(cellId, null);
}

export function showJumpFailure(cellId: WindowId, text: string): void {
  const failure: JumpFailure = { text };
  put(cellId, failure);
  setTimeout(() => {
    if (useJumpFailureStore.getState().byCell.get(cellId) === failure) put(cellId, null);
  }, JUMP_FAILURE_MS);
}
