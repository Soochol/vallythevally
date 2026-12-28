import { createContext, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { PlateScope } from "../overlay/PagePlate";

const FloatSlot = createContext<HTMLElement | null | undefined>(undefined);

export function PageDrop({ children }: { children: ReactNode }) {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  return (
    <PlateScope value={desktop}>
      <FloatSlot value={desktop ? slot : undefined}>
        {children}
        {desktop && (
          <div className="page-float">
            <div ref={setSlot} className="page-float-bar" />
          </div>
        )}
      </FloatSlot>
    </PlateScope>
  );
}

export function PageFloat({ children }: { children: ReactNode }) {
  const slot = useContext(FloatSlot);
  if (slot === undefined) return children;
  return slot === null ? null : createPortal(children, slot);
}
