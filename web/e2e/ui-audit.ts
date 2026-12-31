import type { Page } from "@playwright/test";

export interface UiMetrics {
  readonly borderSides: number;
  readonly controlHeights: number;
  readonly directionTextPercent: number;
  readonly semiboldTextPercent: number;
}

export type PageUiMetrics = Omit<UiMetrics, "directionTextPercent">;

export const UI_CEILINGS: UiMetrics = {
  borderSides: 14,
  controlHeights: 9,
  directionTextPercent: 27,
  semiboldTextPercent: 9,
};

export const PAGE_UI_CEILINGS: PageUiMetrics = {
  borderSides: 14,
  controlHeights: 9,
  semiboldTextPercent: 16,
};

export interface BorderSample {
  readonly selector: string;
  readonly sides: readonly string[];
  readonly color: string;
}

export interface SemiboldSample {
  readonly selector: string;
  readonly text: string;
  readonly weight: string;
}

export interface UiDetails {
  readonly metrics: UiMetrics;
  readonly borderSamples: readonly BorderSample[];
  readonly heights: readonly number[];
  readonly semiboldSamples: readonly SemiboldSample[];
  readonly totalTexts: number;
}

export interface BaselineSample {
  readonly x: number;
  readonly y: number;
  readonly selector: string;
  readonly text: string;
  readonly kind: "control" | "text";
}

export interface PageBaseline {
  readonly frameInnerLeft: number;
  readonly winPadX: number;
  readonly expectedStarts: readonly number[];
  readonly actualStarts: readonly number[];
  readonly unexpected: readonly BaselineSample[];
}

export async function measureUiDetails(page: Page): Promise<UiDetails> {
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

    const describeElement = (element: Element): string => {
      const tag = element.tagName.toLowerCase();
      const classes = Array.from(element.classList).slice(0, 2);
      return classes.length > 0 ? `${tag}.${classes.join(".")}` : tag;
    };

    const invisibleColor = (color: string): boolean => color === "transparent" || color === gridLine || /(?:,\s*|\/\s*)0\)$/.test(color);
    const clipsOverflow = (value: string): boolean => value === "hidden" || value === "clip" || value === "scroll" || value === "auto";
    const isFixedContainingBlock = (ancestorStyle: CSSStyleDeclaration): boolean =>
      ancestorStyle.transform !== "none" ||
      ancestorStyle.perspective !== "none" ||
      ancestorStyle.filter !== "none" ||
      /\b(paint|layout|strict|content)\b/.test(ancestorStyle.contain);
    const isClippedByAncestor = (rect: DOMRect, start: Element | null, fixedLayer: boolean): boolean => {
      let checkOverflow = !fixedLayer;
      for (let current = start; current && current !== document.documentElement; current = current.parentElement) {
        const ancestorStyle = getComputedStyle(current);
        if (ancestorStyle.display === "none") return true;
        if (ancestorStyle.display === "contents") continue;
        if (ancestorStyle.opacity === "0") return true;
        if (!checkOverflow && isFixedContainingBlock(ancestorStyle)) checkOverflow = true;
        if (!checkOverflow) continue;
        const clipsX = clipsOverflow(ancestorStyle.overflowX);
        const clipsY = clipsOverflow(ancestorStyle.overflowY);
        if (clipsX || clipsY) {
          const clip = current.getBoundingClientRect();
          if (clipsX && (clip.width <= 0 || rect.right <= clip.left || rect.left >= clip.right)) return true;
          if (clipsY && (clip.height <= 0 || rect.bottom <= clip.top || rect.top >= clip.bottom)) return true;
        }
        if (ancestorStyle.position === "fixed") checkOverflow = false;
      }
      return false;
    };
    const controlSelector = "button, [role=button], [role=tab], input, select, [role=combobox]";
    const tileSelector = ".eb-tile, .eb-flow-segment, .hm-tile, .hm-theme-cell, .hm-lead-tile, .mk-tile, .rv-block";
    const sides = [
      ["top", "t"],
      ["right", "r"],
      ["bottom", "b"],
      ["left", "l"],
    ] as const;
    const heights = new Set<number>();
    const borderGroups = new Map<string, { selector: string; sides: Set<string>; color: string }>();
    const semiboldSamples: { selector: string; text: string; weight: string }[] = [];
    let borderSides = 0;
    let texts = 0;
    let direction = 0;
    let semibold = 0;

    for (const element of document.querySelectorAll<HTMLElement>("body *")) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || box.right <= 0 || box.bottom <= 0 || box.left >= innerWidth || box.top >= innerHeight) continue;
      const style = getComputedStyle(element);
      if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") continue;
      if (isClippedByAncestor(box, element.parentElement, style.position === "fixed")) continue;
      let selector: string | null = null;
      const selectorOf = (): string => {
        if (selector === null) selector = describeElement(element);
        return selector;
      };
      for (const [side, short] of sides) {
        const width = style.getPropertyValue(`border-${side}-width`);
        const kind = style.getPropertyValue(`border-${side}-style`);
        const color = style.getPropertyValue(`border-${side}-color`);
        if (width === "0px" || kind === "none" || invisibleColor(color)) continue;
        borderSides += 1;
        const name = selectorOf();
        const key = `${name}\0${color}`;
        const existing = borderGroups.get(key);
        if (existing) {
          existing.sides.add(short);
        } else if (borderGroups.size < 40) {
          borderGroups.set(key, { selector: name, sides: new Set([short]), color });
        }
      }
      if (element.matches(controlSelector) && !element.matches(tileSelector)) heights.add(Math.round(box.height));
      const textNode = Array.from(element.childNodes).find((node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim() !== "");
      if (!textNode) continue;
      texts += 1;
      if (directionColors.has(style.color)) direction += 1;
      if (Number(style.fontWeight) >= 600) {
        semibold += 1;
        if (semiboldSamples.length < 25) {
          semiboldSamples.push({
            selector: selectorOf(),
            text: (textNode.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40),
            weight: style.fontWeight,
          });
        }
      }
    }

    const percent = (count: number): number => (texts === 0 ? 0 : Math.ceil((count / texts) * 100));
    return {
      metrics: { borderSides, controlHeights: heights.size, directionTextPercent: percent(direction), semiboldTextPercent: percent(semibold) },
      borderSamples: Array.from(borderGroups.values(), (entry) => ({ selector: entry.selector, sides: Array.from(entry.sides), color: entry.color })),
      heights: Array.from(heights).sort((a, b) => a - b),
      semiboldSamples,
      totalTexts: texts,
    };
  });
}

export async function measureUi(page: Page): Promise<UiMetrics> {
  return (await measureUiDetails(page)).metrics;
}

export async function measurePageBaseline(page: Page): Promise<PageBaseline> {
  return page.evaluate(() => {
    const frame = document.querySelector<HTMLElement>("main.page-stage .page-frame");
    if (!frame) throw new Error("main.page-stage .page-frame 요소를 찾을 수 없습니다");
    const body = frame.querySelector<HTMLElement>(".page-frame-body");
    if (!body) throw new Error(".page-frame-body 요소를 찾을 수 없습니다");

    const frameRect = frame.getBoundingClientRect();
    const frameStyle = getComputedStyle(frame);
    const frameInnerLeft = Math.round(frameRect.left + parseFloat(frameStyle.paddingLeft));

    const probe = document.createElement("span");
    probe.style.position = "absolute";
    probe.style.visibility = "hidden";
    probe.style.paddingLeft = "var(--win-pad-x)";
    frame.append(probe);
    const parsedPad = parseFloat(getComputedStyle(probe).paddingLeft);
    probe.remove();
    const winPadX = Number.isNaN(parsedPad) ? 12 : Math.round(parsedPad);
    const cardless = frame.closest("[data-cardless]") !== null;
    const expectedStarts = cardless ? [frameInnerLeft] : [frameInnerLeft, frameInnerLeft + winPadX];

    const describeElement = (element: Element): string => {
      const tag = element.tagName.toLowerCase();
      const classes = Array.from(element.classList).slice(0, 2);
      return classes.length > 0 ? `${tag}.${classes.join(".")}` : tag;
    };
    const isHidden = (element: Element): boolean => {
      const style = getComputedStyle(element);
      return style.visibility === "hidden" || style.display === "none" || style.opacity === "0";
    };
    const isInViewport = (rect: DOMRect): boolean =>
      rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth;
    const isClipped = (rect: DOMRect, start: Element | null): boolean => {
      let current = start;
      while (current && current !== document.documentElement) {
        const style = getComputedStyle(current);
        if (style.visibility === "hidden" || style.display === "none" || style.opacity === "0") return true;
        const clipsX = style.overflowX === "hidden" || style.overflowX === "clip" || style.overflowX === "scroll" || style.overflowX === "auto";
        const clipsY = style.overflowY === "hidden" || style.overflowY === "clip" || style.overflowY === "scroll" || style.overflowY === "auto";
        if (clipsX || clipsY) {
          const clip = current.getBoundingClientRect();
          if (clipsX && (rect.right <= clip.left || rect.left >= clip.right)) return true;
          if (clipsY && (rect.bottom <= clip.top || rect.top >= clip.bottom)) return true;
        }
        current = current.parentElement;
      }
      return false;
    };

    const controlSelector = "button, [role=button], [role=tab], input, select, [role=combobox], textarea";
    const groupSelector = ".ui-seg, .bt-segment, .cm-editor";
    const recordedControls = new Set<Element>();
    const visitedGroups = new Set<Element>();
    const insideRecordedControl = (element: Element): boolean => {
      let current: Element | null = element;
      while (current && current !== body) {
        if (recordedControls.has(current)) return true;
        current = current.parentElement;
      }
      return false;
    };

    const items: { x: number; y: number; selector: string; text: string; kind: "control" | "text" }[] = [];
    const recordControl = (target: Element): void => {
      const box = target.getBoundingClientRect();
      if (isInViewport(box) && !isHidden(target) && !isClipped(box, target.parentElement)) {
        recordedControls.add(target);
        const bleed = Math.min(0, parseFloat(getComputedStyle(target).marginLeft) || 0);
        items.push({
          x: Math.round(box.left - bleed),
          y: Math.round(box.top + box.height / 2),
          selector: describeElement(target),
          text: (target.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40),
          kind: "control",
        });
      }
    };

    for (const element of body.querySelectorAll("*")) {
      if (element.closest("svg, canvas, .mk-lines-yaxis, .mk-lines-xaxis, .eb-wall, .bt-neighbor-grid, .bt-rules li > *, .hm-theme-nav-cols") !== null) continue;
      const group = element.closest(groupSelector);
      if (group !== null) {
        if (!visitedGroups.has(group)) {
          visitedGroups.add(group);
          recordControl(group);
        }
        continue;
      }
      if (element.matches(controlSelector)) {
        recordControl(element);
        continue;
      }
      if (insideRecordedControl(element) || isHidden(element)) continue;
      if (element.matches(".mk-swatch, .ui-badge, .symbol-mark, .bt-trust-mark")) {
        const box = element.getBoundingClientRect();
        if (isInViewport(box) && !isClipped(box, element.parentElement)) {
          items.push({
            x: Math.round(box.left),
            y: Math.round(box.top + box.height / 2),
            selector: describeElement(element),
            text: element.getAttribute("data-line") ?? "",
            kind: "text",
          });
        }
        continue;
      }
      for (const node of element.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE) continue;
        const text = (node.textContent ?? "").trim().replace(/\s+/g, " ");
        if (text === "") continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const rect = range.getBoundingClientRect();
        if (!isInViewport(rect) || isClipped(rect, element)) continue;
        items.push({
          x: Math.round(rect.left),
          y: Math.round(rect.top + rect.height / 2),
          selector: describeElement(element),
          text: text.slice(0, 40),
          kind: "text",
        });
      }
    }

    items.sort((a, b) => a.y - b.y || a.x - b.x);
    const bands: { y: number; leftmost: (typeof items)[number] }[] = [];
    for (const item of items) {
      const current = bands.at(-1);
      if (current && item.y - current.y <= 4) {
        if (item.x < current.leftmost.x) current.leftmost = item;
      } else {
        bands.push({ y: item.y, leftmost: item });
      }
    }

    const leftRows = bands.map((band) => band.leftmost).filter((row) => row.x <= frameInnerLeft + 120);
    const actualStarts = Array.from(new Set(leftRows.map((row) => row.x))).sort((a, b) => a - b);
    const byX = new Map<number, (typeof items)[number][]>();
    for (const row of leftRows) {
      if (expectedStarts.some((start) => Math.abs(row.x - start) <= 1)) continue;
      const bucket = byX.get(row.x) ?? [];
      if (bucket.length < 3) {
        bucket.push(row);
        byX.set(row.x, bucket);
      }
    }
    const unexpected = Array.from(byX.entries())
      .sort(([a], [b]) => a - b)
      .flatMap(([, samples]) => samples)
      .slice(0, 30);

    return { frameInnerLeft, winPadX, expectedStarts, actualStarts, unexpected };
  });
}
