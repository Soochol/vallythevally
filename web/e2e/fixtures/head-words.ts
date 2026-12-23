import type { Locator } from "@playwright/test";

export type HeadWords = {
  readonly frameWidth: number;
  readonly rowWidth: number;
  readonly nameWidth: number;
  readonly nameOverflow: number;
  readonly visible: string[];
  readonly hidden: string[];
  readonly cut: string[];
  readonly widths: string[];
};

export const headWords = (row: Locator): Promise<HeadWords> => row.evaluate((element) => {
  const head = element.parentElement!;
  const frame = element.closest(".window-frame, .dock-group")!;
  const words: { text: string; width: number; state: "visible" | "hidden" | "cut" }[] = [];
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const owner = node.parentElement!;
    if (owner.closest(".sr-only")) continue;
    for (const match of node.textContent!.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const box = range.getBoundingClientRect();
      let { left, right, top, bottom } = frame.getBoundingClientRect();
      for (let at: Element | null = owner; at && at !== frame; at = at.parentElement) {
        const style = getComputedStyle(at);
        if (style.overflowX === "visible" && style.overflowY === "visible") continue;
        const clip = at.getBoundingClientRect();
        left = Math.max(left, clip.left);
        right = Math.min(right, clip.right);
        top = Math.max(top, clip.top);
        bottom = Math.min(bottom, clip.bottom);
      }
      const middleX = (box.left + box.right) / 2;
      const middleY = (box.top + box.bottom) / 2;
      const shown = box.width > 0 && middleY > top && middleY < bottom;
      const outside = !shown || box.left >= right - 0.5 || box.right <= left + 0.5;
      const inside = shown && box.left >= left - 0.5 && box.right <= right + 0.5 && middleX > left;
      words.push({ text: match[0], width: Math.round(box.width * 10) / 10, state: inside ? "visible" : outside ? "hidden" : "cut" });
    }
  }
  const of = (state: string) => words.filter((word) => word.state === state).map((word) => word.text);
  const width = (node: Element) => Math.round(node.getBoundingClientRect().width * 10) / 10;
  const heading = head.querySelector("[role=heading]")!;
  return {
    frameWidth: width(frame),
    rowWidth: width(element),
    nameWidth: width(heading),
    nameOverflow: Math.max(...[heading, ...heading.querySelectorAll("*")].map((node) => node.scrollWidth - node.clientWidth)),
    visible: of("visible"),
    hidden: of("hidden"),
    cut: of("cut"),
    widths: words.map((word) => `${word.text}=${word.width}`),
  };
});
