export interface ScrollPosition {
  readonly top: number;
  readonly viewport: number;
  readonly content: number;
}

const READING_RATIO = 0.2;

export function readingLine({ top, viewport, content }: ScrollPosition): number {
  const remaining = Math.max(0, content - viewport - top);
  const ending = viewport > 0 && content > viewport ? Math.max(0, 1 - remaining / viewport) : 0;
  return top + viewport * (READING_RATIO + (1 - READING_RATIO) * ending);
}

export function activeIndex(sectionTops: readonly number[], line: number): number {
  return Math.max(0, sectionTops.findLastIndex((top) => top <= line));
}
