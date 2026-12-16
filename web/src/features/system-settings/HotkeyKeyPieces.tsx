import { Fragment } from "react";
import { Kbd } from "../ui/Kbd";

export function HotkeyKeyPieces({ pieces }: { pieces: readonly string[] }) {
  return (
    <>
      {pieces.map((piece, index) => (
        <Fragment key={index}>
          {index > 0 && <span aria-hidden="true" className="text-text-3">+</span>}
          <Kbd>{piece}</Kbd>
        </Fragment>
      ))}
    </>
  );
}
