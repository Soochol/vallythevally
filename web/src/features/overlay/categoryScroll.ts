import { type RefObject, useRef, useState } from "react";

const HEAD_REACH_PX = 40;

export interface CategoryScroll {
  readonly list: RefObject<HTMLDivElement | null>;
  readonly category: string;
  setCategory(name: string): void;
  scrollToCategory(name: string, behavior: ScrollBehavior): void;
  releaseJump(): void;
  readonly follow: { onScroll(): void; onScrollEnd(): void; onWheel(): void; onPointerDown(): void };
}

export function useCategoryScroll(start: string | (() => string)): CategoryScroll {
  const list = useRef<HTMLDivElement>(null);
  const jumping = useRef(false);
  const [category, setCategory] = useState(start);

  const scrollToCategory = (name: string, behavior: ScrollBehavior) => {
    const box = list.current;
    const head = box?.querySelector<HTMLElement>(`[data-category="${CSS.escape(name)}"]`);
    if (!box || !head) return;
    const top = Math.max(0, Math.min(head.offsetTop, box.scrollHeight - box.clientHeight));
    jumping.current = Math.abs(top - box.scrollTop) >= 1;
    box.scrollTo({ top, behavior });
  };
  const releaseJump = () => { jumping.current = false; };
  const followScroll = () => {
    const box = list.current;
    if (!box || jumping.current) return;
    const heads = [...box.querySelectorAll<HTMLElement>("[data-category]")];
    const atEnd = box.scrollTop > 0 && box.scrollTop + box.clientHeight >= box.scrollHeight - 2;
    const seen = atEnd ? heads.at(-1) : heads.filter((head) => head.offsetTop - box.scrollTop < HEAD_REACH_PX).at(-1);
    if (seen?.dataset.category) setCategory(seen.dataset.category);
  };

  return { list, category, setCategory, scrollToCategory, releaseJump, follow: { onScroll: followScroll, onScrollEnd: releaseJump, onWheel: releaseJump, onPointerDown: releaseJump } };
}
