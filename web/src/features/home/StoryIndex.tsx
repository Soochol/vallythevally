import { type KeyboardEvent, type RefObject, useRef } from "react";
import { scrollBehavior } from "../../lib/motion";
import { SlidingPlate } from "../overlay/PagePlate";

export interface StoryIndexItem {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly value: string;
  readonly tone?: "up" | "down" | "flat";
}

export interface StoryIndexGroup {
  readonly title: string;
  readonly items: readonly StoryIndexItem[];
}

interface StoryIndexProps {
  readonly label: string;
  readonly groups: readonly StoryIndexGroup[];
  readonly chosenId: string;
  readonly stage: RefObject<HTMLElement | null>;
  readonly onChoose: (id: string) => void;
}

export function StoryIndex({ label, groups, chosenId, stage, onChoose }: StoryIndexProps) {
  const index = useRef<HTMLElement>(null);

  const choose = (id: string) => {
    onChoose(id);
    const top = stage.current?.getBoundingClientRect().top ?? 0;
    const below = index.current?.getBoundingClientRect().top ?? 0;
    if (below > top) stage.current?.scrollIntoView({ block: "start", behavior: scrollBehavior() });
  };

  const step = (event: KeyboardEvent<HTMLElement>) => {
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (by === 0) return;
    event.preventDefault();
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    const next = ids[(ids.indexOf(chosenId) + by + ids.length) % ids.length]!;
    onChoose(next);
    index.current?.querySelector<HTMLElement>(`[data-story-pick="${CSS.escape(next)}"]`)?.focus();
  };

  return (
    <nav ref={index} className="home-story-index" aria-label={label} onKeyDown={step}>
      <SlidingPlate soft />
      {groups.map((group) => (
        <section key={group.title} aria-label={group.title}>
          <h4>{group.title}</h4>
          <ul>
            {group.items.map((item) => (
              <li key={item.id}>
                <button type="button" className="home-story-pick" data-story-pick={item.id} aria-current={item.id === chosenId} onClick={() => choose(item.id)}>
                  <span>
                    <strong>{item.title}</strong>
                    <small>{item.note}</small>
                  </span>
                  <b className="num" data-tone={item.tone}>
                    {item.value}
                  </b>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </nav>
  );
}
