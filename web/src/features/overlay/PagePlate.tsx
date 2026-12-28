import { createContext, useContext } from "react";
import { useSlidingPlate } from "./slidingPlate";

export const PlateScope = createContext(false);

const CHOSEN = ":is([aria-pressed=true], [aria-checked=true], [aria-selected=true], [aria-current=true], [aria-current=page])";

const chosenItem = (box: HTMLElement) => box.querySelector<HTMLElement>(CHOSEN);

function Plate({ as: Tag, soft }: { as: "span" | "li"; soft: boolean }) {
  const { box, plate } = useSlidingPlate<HTMLElement>("xy", chosenItem);
  return (
    <Tag
      ref={(node: HTMLElement | null) => {
        plate.current = node;
        box.current = node?.parentElement ?? null;
      }}
      className="page-plate"
      data-soft={soft ? "" : undefined}
      aria-hidden="true"
    />
  );
}

export function SlidingPlate({ as = "span", soft = false }: { as?: "span" | "li"; soft?: boolean }) {
  return useContext(PlateScope) ? <Plate as={as} soft={soft} /> : null;
}
