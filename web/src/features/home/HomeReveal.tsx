import { type ReactNode, useEffect, useRef, useState } from "react";
import { useInView } from "../market-page/useInView";

const REVEAL_MARGIN = "0px 0px -8% 0px";

export function HomeReveal({ animate, children }: { readonly animate: boolean; readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { rootMargin: REVEAL_MARGIN });
  const [shown, setShown] = useState(!animate);

  useEffect(() => {
    if (!animate || inView) setShown(true);
  }, [animate, inView]);

  return (
    <div ref={ref} className="home-reveal" data-reveal={shown ? "shown" : "pending"}>
      {children}
    </div>
  );
}
