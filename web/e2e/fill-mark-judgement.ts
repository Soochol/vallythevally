export interface FillMarkJudgement {
  readonly marks: number;
  readonly obstacles: number;
  readonly tradePrices: number;
  readonly full: number;
  readonly short: number;
  readonly solo: number;
  readonly hidden: string[];
  readonly partial: string[];
  readonly overlaps: string[];
  readonly clippedValues: string[];
}

export function judgeFillMarks(root: Element): FillMarkJudgement {
  type Rect = { x: number; y: number; r: number; b: number };
  const rectOf = (rc: DOMRect): Rect => ({ x: rc.left, y: rc.top, r: rc.right, b: rc.bottom });
  const area = (rc: Rect) => Math.max(0, rc.r - rc.x) * Math.max(0, rc.b - rc.y);
  const clip = (rc: Rect, el: Element): Rect => {
    let out = rc;
    for (let a: Element | null = el; a !== null; a = a.parentElement) {
      const style = getComputedStyle(a);
      if (style.overflowX !== "visible" || style.overflowY !== "visible") {
        const box = a.getBoundingClientRect();
        out = { x: Math.max(out.x, box.left), y: Math.max(out.y, box.top), r: Math.min(out.r, box.right), b: Math.min(out.b, box.bottom) };
      }
      if (a === root) break;
    }
    return out;
  };
  const textRects = (el: Element) => {
    const out: { rect: Rect; whole: Rect; text: string }[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!(node.textContent ?? "").trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rc of range.getClientRects()) {
        if (rc.width <= 0 || rc.height <= 0) continue;
        out.push({ rect: clip(rectOf(rc), node.parentElement!), whole: rectOf(rc), text: node.textContent ?? "" });
      }
    }
    return out;
  };
  const shownFraction = (el: Element): number => {
    const rc = el.getBoundingClientRect();
    if (rc.width <= 0 || rc.height <= 0) return 0;
    return area(clip(rectOf(rc), el)) / area(rectOf(rc));
  };
  const obstacles = [
    ...[...root.querySelectorAll(".mw-qty-value")].map((el) => ["잔량", el] as const),
    ...[...root.querySelectorAll(".mw-px-num")].map((el) => ["가격", el] as const),
    ...[...root.querySelectorAll(".mw-box")].map((el) => ["체결목록", el] as const),
    ...[...root.querySelectorAll(".mw-info-cell")].map((el) => ["정보카드", el] as const),
  ].flatMap(([tag, el]) => textRects(el).filter((t) => area(t.rect) > 0).map((t) => ({ tag, rect: t.rect, text: t.text })));
  const hidden: string[] = [];
  const partial: string[] = [];
  const overlaps: string[] = [];
  const counts = { full: 0, short: 0, solo: 0 };
  const marks = [...root.querySelectorAll<HTMLElement>('[data-testid="ladder-fill"]')];
  for (const mark of marks) {
    const name = `${mark.dataset.side}${mark.dataset.price}:${mark.dataset.quantity}`;
    const lead = mark.querySelector(".fill-lead")!;
    const side = mark.querySelector(".fill-core > i")!;
    const quantity = mark.querySelector(".fill-core > b")!;
    const fractions = { lead: shownFraction(lead), side: shownFraction(side), quantity: shownFraction(quantity) };
    for (const [part, fraction] of Object.entries(fractions)) if (fraction > 0.02 && fraction < 0.98) partial.push(`${name} ${part} ${Math.round(fraction * 100)}%`);
    const seen = (fraction: number) => fraction >= 0.98;
    if (!seen(fractions.side)) {
      hidden.push(name);
      continue;
    }
    if (seen(fractions.quantity) && seen(fractions.lead)) counts.full += 1;
    else if (seen(fractions.quantity)) counts.short += 1;
    else counts.solo += 1;
    const shown = [lead, side, quantity].filter((part) => seen(shownFraction(part))).map((part) => clip(rectOf(part.getBoundingClientRect()), part));
    for (const rect of shown) {
      for (const ob of obstacles) {
        const w = Math.min(rect.r, ob.rect.r) - Math.max(rect.x, ob.rect.x);
        const h = Math.min(rect.b, ob.rect.b) - Math.max(rect.y, ob.rect.y);
        if (w > 0.5 && h > 0.5) overlaps.push(`${name} / ${ob.tag} ${ob.text}`);
      }
    }
  }
  const clippedValues = [...root.querySelectorAll<HTMLElement>(".mw-qty-value, .mw-trade-qty, .mw-card-row b")]
    .filter((el) => el.getBoundingClientRect().width > 0 && (shownFraction(el) < 0.98 || el.scrollWidth > el.clientWidth + 0.5))
    .map((el) => `${el.className} ${el.textContent}`);
  return { marks: marks.length, obstacles: obstacles.length, tradePrices: [...root.querySelectorAll(".mw-trade-price")].filter((el) => shownFraction(el) >= 0.98).length, ...counts, hidden, partial, overlaps, clippedValues };
}
