import { type RefObject, useLayoutEffect } from "react";

export const NO_FIT_STEPS: readonly string[] = [];

const digitShape = (text: string): string => text.replace(/\d/g, "0");

const drawnText = (row: HTMLElement): string =>
  [row.textContent, ...[...row.querySelectorAll<HTMLElement>("[data-short], [data-alt]")].flatMap(({ dataset }) => [dataset.short, dataset.alt])].join("|");

function fitRow(row: HTMLElement, steps: readonly string[]): void {
  row.dataset.fit = "";
  for (let taken = 1; taken <= steps.length && row.scrollWidth > row.clientWidth; taken += 1) {
    row.dataset.fit = steps.slice(0, taken).join(" ");
  }
}

export function useRowFit(row: RefObject<HTMLElement | null>, steps: readonly string[]): void {
  useLayoutEffect(() => {
    const node = row.current;
    if (node === null || steps.length === 0) return;
    let mounted = true;
    let fitted: string | null = null;
    const refit = () => fitRow(node, steps);
    const refitForText = () => {
      const shape = digitShape(drawnText(node));
      if (shape === fitted) return;
      fitted = shape;
      refit();
    };
    refitForText();
    const text = new MutationObserver((changes) => {
      if (changes.some(({ type }) => type === "childList")) fitted = null;
      refitForText();
    });
    text.observe(node, { attributeFilter: ["data-short", "data-alt"], characterData: true, childList: true, subtree: true });
    const size = new ResizeObserver(refit);
    size.observe(node);
    void document.fonts?.ready.then(() => {
      if (mounted) refit();
    });
    return () => {
      mounted = false;
      text.disconnect();
      size.disconnect();
    };
  }, [row, steps]);
}
