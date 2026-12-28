import { Kbd } from "../ui/Kbd";
import type { SpokenWord } from "./tips";

export function TipLine({ words }: { readonly words: readonly SpokenWord[] }) {
  return (
    <span className="tip-line">
      {words.map((word, index) => (word.kind === "key" ? <Kbd key={index} variant="box">{word.text}</Kbd> : <span key={index}>{word.text}</span>))}
    </span>
  );
}
