import type { QueryClient } from "@tanstack/react-query";
import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { WINDOW_KINDS, type WindowId } from "../../layout/kinds";
import { useLayoutStore } from "../../stores/layout";
import { isFollowsWindow, linkedWindowSymbol } from "../../stores/layoutLinks";
import { useSelectionStore } from "../../stores/selection";
import { type Box, contains, type Point } from "./box";
import { showsPrivateParts } from "./screenPicture";

const FRAMES = ".window-frame, .dock-group";
const NAME_TOKEN = /^[가-힣A-Za-z0-9]{2,20}$/;
const CODE_TOKEN = /^(?=.*\d)[0-9A-Za-z]{6}$/;

export interface CaptureTarget {
  readonly element: HTMLElement;
  readonly box: Box;
  readonly name: string;
  readonly symbolToken: string | null;
  readonly hidesAmounts: boolean;
}

const windowIdOf = (frame: HTMLElement): string | undefined =>
  frame.dataset.canvasWindow ?? frame.dataset.dockFloat ?? frame.dataset.dockWindow;

function symbolTokenOf(code: string, name: string | undefined): string | null {
  if (name !== undefined && NAME_TOKEN.test(name)) return `$${name}`;
  return CODE_TOKEN.test(code) ? `$${code}` : null;
}

function targetOf(element: HTMLElement, queryClient: QueryClient): CaptureTarget | null {
  const { layout, groupSymbols } = useLayoutStore.getState();
  const window = layout.windows.find((item) => item.id === windowIdOf(element));
  const { x, y, width, height } = element.getBoundingClientRect();
  if (window === undefined || width === 0 || height === 0) return null;
  const kindName = WINDOW_KINDS[window.kind].name;
  const code = isFollowsWindow(window)
    ? linkedWindowSymbol(layout, window.id as WindowId, useSelectionStore.getState().activeCell, groupSymbols)
    : null;
  const symbolName = code === null ? undefined : queryClient.getQueryData<SymbolInfo>(["symbol", code])?.name;
  const box = { x, y, width, height };
  return {
    element,
    box,
    name: symbolName === undefined ? kindName : `${symbolName} ${kindName}`,
    symbolToken: code === null ? null : symbolTokenOf(code, symbolName),
    hidesAmounts: showsPrivateParts(box, element),
  };
}

export const captureTargets = (queryClient: QueryClient): readonly CaptureTarget[] =>
  [...document.querySelectorAll<HTMLElement>(FRAMES)].flatMap((frame) => targetOf(frame, queryClient) ?? []);

export function targetAt(targets: readonly CaptureTarget[], point: Point): CaptureTarget | null {
  for (const element of document.elementsFromPoint(point.x, point.y)) {
    const frame = element.closest(FRAMES);
    const target = frame === null ? undefined : targets.find((item) => item.element === frame);
    if (target !== undefined) return target;
  }
  return null;
}

export const targetHolding = (targets: readonly CaptureTarget[], region: Box): CaptureTarget | null => {
  const holding = targetAt(targets, { x: region.x + region.width / 2, y: region.y + region.height / 2 });
  return holding !== null && contains(holding.box, region) ? holding : null;
};
