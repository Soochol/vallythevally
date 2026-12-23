import { useEffect, useRef, useState } from "react";

export function useBandHidden() {
  const header = useRef<HTMLElement>(null);
  const [bandHidden, setBandHidden] = useState(false);
  useEffect(() => {
    const band = header.current?.parentElement?.querySelector(".jrn-band");
    if (!band || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => setBandHidden(entry?.isIntersecting === false));
    observer.observe(band);
    return () => observer.disconnect();
  }, []);
  return { header, bandHidden };
}
