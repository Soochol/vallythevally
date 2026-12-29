import { type ReactNode, useCallback, useRef, useState } from "react";
import { TipDrop, type TipDropHandle } from "./TipDrop";
import { pointRect } from "./tipPlace";

interface Tip {
  readonly key: string;
  readonly content: ReactNode;
}

interface PointerSpot {
  readonly clientX: number;
  readonly clientY: number;
}

export interface PointerTip {
  readonly tip: ReactNode;
  readonly showTip: (spot: PointerSpot, key: string, content: () => ReactNode) => void;
  readonly hideTip: () => void;
}

export function usePointerTip(): PointerTip {
  const [tip, setTip] = useState<Tip | null>(null);
  const drop = useRef<TipDropHandle>(null);
  const point = useRef(pointRect(0, 0));

  const showTip = useCallback((spot: PointerSpot, key: string, content: () => ReactNode) => {
    point.current = pointRect(spot.clientX, spot.clientY);
    drop.current?.place();
    setTip((current) => (current?.key === key ? current : { key, content: content() }));
  }, []);
  const hideTip = useCallback(() => setTip(null), []);

  return {
    tip: tip && <TipDrop ref={drop} anchor={() => point.current} placement="pointer" follows contentKey={tip.key}>{tip.content}</TipDrop>,
    showTip,
    hideTip,
  };
}
