import { scrollBehavior } from "../../lib/motion";
import type { CategoryScroll } from "./categoryScroll";
import { useSlidingPlate } from "./slidingPlate";

interface Props {
  readonly label: string;
  readonly names: readonly string[];
  readonly found: ReadonlySet<string>;
  readonly scroll: CategoryScroll;
  readonly nameOf?: (name: string) => string;
  onJump?(): void;
}

const chosenCategory = (box: HTMLElement) => box.querySelector<HTMLElement>("[aria-current=true]");

export function CategoryNav({ label, names, found, scroll, nameOf = (name) => name, onJump }: Props) {
  const { box, plate } = useSlidingPlate<HTMLElement>("y", chosenCategory);
  return (
    <nav ref={box} className="ind-find-cats" aria-label={label}>
      <span ref={plate} className="ind-find-plate" aria-hidden="true" />
      {names.map((name) => (
        <button
          key={name}
          type="button"
          className="ind-find-cat"
          disabled={!found.has(name)}
          aria-current={found.has(name) && name === scroll.category ? "true" : undefined}
          onClick={() => {
            scroll.setCategory(name);
            scroll.scrollToCategory(name, scrollBehavior());
            onJump?.();
          }}
        >
          {nameOf(name)}
        </button>
      ))}
    </nav>
  );
}
