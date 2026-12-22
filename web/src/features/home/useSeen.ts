import { type RefObject, useEffect, useState } from "react";
import { useInView } from "../market-page/useInView";

const SEEN_MARGIN = "-44px 0px 0px 0px";

export function useSeen(ref: RefObject<HTMLElement | null>): { readonly inView: boolean; readonly seen: boolean } {
  const inView = useInView(ref, { rootMargin: SEEN_MARGIN });
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (inView) setSeen(true);
  }, [inView]);
  return { inView, seen: seen || inView };
}
