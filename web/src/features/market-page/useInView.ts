import { useEffect, useState, type RefObject } from "react";

const DEFAULT_ROOT_MARGIN = "200px 0px 200px 0px";

export function findScrollRoot(element: Element): Element | null {
  let parent = element.parentElement;
  while (parent !== null) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") return parent;
    parent = parent.parentElement;
  }
  return null;
}

export function useInView(
  ref: RefObject<Element | null>,
  options: { rootMargin?: string; initial?: boolean } = {},
): boolean {
  const { rootMargin = DEFAULT_ROOT_MARGIN, initial = false } = options;
  const [inView, setInView] = useState<boolean>(() => typeof IntersectionObserver === "undefined" || initial);

  useEffect(() => {
    const target = ref.current;
    if (target === null || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const root = findScrollRoot(target);
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry !== undefined) setInView(entry.isIntersecting);
      },
      { root, rootMargin },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [ref, rootMargin]);

  return inView;
}
