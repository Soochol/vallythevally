import type { WindowList } from "../layout/dock/fit";
import { isLadderKind, type WindowId, type WindowRef } from "../layout/kinds";
import type { WatchGrid } from "../layout/windows/watchGrid";
import { watchWindowMinWidth } from "../layout/windows/watchSizing";
import { browserScrollbarWidth } from "../lib/scrollbarWidth";
import { appliedDensity, densitySpec, type Density } from "../persist/density";
import type { WindowState } from "./layoutModel";
import { ladderDensity } from "./ui";

export interface WindowRefOptions {
  readonly listDensity?: Density;
  readonly scrollbarPx?: number;
  readonly outerMin?: { readonly window: WindowId; readonly size: NonNullable<WindowRef["outerMin"]> };
}

export function currentWatchMinWidth(
  grid: Pick<WatchGrid, "cols" | "rows"> | undefined,
  options?: WindowRefOptions,
): number | undefined {
  const listSpec = densitySpec(options?.listDensity ?? appliedDensity());
  const scrollbarPx = options?.scrollbarPx ?? browserScrollbarWidth();
  return watchWindowMinWidth(grid, listSpec, scrollbarPx);
}

export function windowRefs(
  windows: readonly WindowState[],
  density: Density = ladderDensity(),
  options?: WindowRefOptions,
): WindowList {
  const listSpec = densitySpec(options?.listDensity ?? appliedDensity());
  const scrollbarPx = options?.scrollbarPx ?? browserScrollbarWidth();
  const [first, ...rest] = windows.map((window): WindowRef => {
    const minWidth = window.kind === "watchlist"
      ? watchWindowMinWidth(window.grid, listSpec, scrollbarPx)
      : undefined;
    return {
      id: window.id,
      kind: window.kind,
      ladderDensity: isLadderKind(window.kind) ? density : undefined,
      ...(minWidth !== undefined ? { minWidth } : {}),
      ...(options?.outerMin?.window === window.id ? { outerMin: options.outerMin.size } : {}),
    };
  });
  if (!first) throw new Error("창이 없는 레이아웃은 배치할 수 없습니다");
  return [first, ...rest];
}
