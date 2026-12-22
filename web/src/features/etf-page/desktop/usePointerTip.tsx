import { type PointerEvent, type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

const OFFSET = 14;
const SCREEN_EDGE = 8;

interface Tip {
  readonly key: string;
  readonly content: ReactNode;
}

export interface PointerTip {
  readonly tip: ReactNode;
  readonly showTip: (event: PointerEvent, key: string, content: () => ReactNode) => void;
  readonly hideTip: () => void;
}

export function usePointerTip(): PointerTip {
  const [tip, setTip] = useState<Tip | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const point = useRef({ x: 0, y: 0 });

  const place = useCallback(() => {
    const node = panel.current;
    if (node === null) return;
    const { x, y } = point.current;
    const { offsetWidth, offsetHeight } = node;
    const left = x + OFFSET + offsetWidth > window.innerWidth - SCREEN_EDGE ? x - offsetWidth - OFFSET : x + OFFSET;
    const top = y + OFFSET + offsetHeight > window.innerHeight - SCREEN_EDGE ? y - offsetHeight - OFFSET : y + OFFSET;
    node.style.transform = `translate(${Math.max(SCREEN_EDGE, left)}px, ${Math.max(SCREEN_EDGE, top)}px)`;
  }, []);

  useLayoutEffect(place, [place, tip]);

  const showTip = useCallback((event: PointerEvent, key: string, content: () => ReactNode) => {
    point.current = { x: event.clientX, y: event.clientY };
    place();
    setTip((current) => (current?.key === key ? current : { key, content: content() }));
  }, [place]);
  const hideTip = useCallback(() => setTip(null), []);

  return {
    tip: tip === null ? null : createPortal(<div ref={panel} className="eb-tip" role="presentation">{tip.content}</div>, document.body),
    showTip,
    hideTip,
  };
}
