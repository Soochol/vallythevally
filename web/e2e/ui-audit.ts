import type { Page } from "@playwright/test";

export interface UiMetrics {
  readonly borderSides: number;
  readonly controlHeights: number;
  readonly directionTextPercent: number;
  readonly semiboldTextPercent: number;
}

export const UI_CEILINGS: UiMetrics = {
  borderSides: 14,
  controlHeights: 9,
  directionTextPercent: 26,
  semiboldTextPercent: 15,
};

export async function measureUi(page: Page): Promise<UiMetrics> {
  return page.evaluate(() => {
    const probe = document.createElement("span");
    document.body.append(probe);
    const resolved = (token: string): string => {
      probe.style.color = `var(${token})`;
      return getComputedStyle(probe).color;
    };
    const directionColors = new Set([resolved("--up"), resolved("--down")]);
    const gridLine = resolved("--line-subtle");
    probe.remove();

    const invisibleColor = (color: string): boolean => color === "transparent" || color === gridLine || /(?:,\s*|\/\s*)0\)$/.test(color);
    const controlSelector = "button, [role=button], [role=tab], input, select, [role=combobox]";
    const heights = new Set<number>();
    let borderSides = 0;
    let texts = 0;
    let direction = 0;
    let semibold = 0;

    for (const element of document.querySelectorAll<HTMLElement>("body *")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || box.right <= 0 || box.bottom <= 0 || box.left >= innerWidth || box.top >= innerHeight) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || style.display === "none") continue;
      for (const side of ["top", "right", "bottom", "left"]) {
        const width = style.getPropertyValue(`border-${side}-width`);
        const kind = style.getPropertyValue(`border-${side}-style`);
        if (width !== "0px" && kind !== "none" && !invisibleColor(style.getPropertyValue(`border-${side}-color`))) borderSides += 1;
      }
      if (element.matches(controlSelector)) heights.add(Math.round(box.height));
      if (!Array.from(element.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() !== "")) continue;
      texts += 1;
      if (directionColors.has(style.color)) direction += 1;
      if (Number(style.fontWeight) >= 600) semibold += 1;
    }

    const percent = (count: number): number => Math.ceil((count / texts) * 100);
    return { borderSides, controlHeights: heights.size, directionTextPercent: percent(direction), semiboldTextPercent: percent(semibold) };
  });
}
