import { Kbd } from "../ui/Kbd";

export function HotkeyKeyPieces({ pieces }: { pieces: readonly string[] }) {
  return (
    <span className="hk-pieces">
      {pieces.map((piece, index) => (
        <Kbd key={index} variant="box">{piece}</Kbd>
      ))}
    </span>
  );
}
