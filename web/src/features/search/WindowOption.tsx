import { WINDOW_KINDS, type WindowKind } from "../../layout/kinds";
import { WINDOW_KIND_VIEWS } from "../workspace/windowKindViews";
import { highlight } from "./highlight";

export function WindowOption({ id, kind, query, selected, blocked, openCount, onPoint, onChoose }: {
  readonly id: string;
  readonly kind: WindowKind;
  readonly query: string;
  readonly selected: boolean;
  readonly blocked: boolean;
  readonly openCount: number;
  readonly onPoint: () => void;
  readonly onChoose: (keepOpen: boolean) => void;
}) {
  const { Icon: KindIcon } = WINDOW_KIND_VIEWS[kind];
  return (
    <li id={id} role="option" aria-selected={selected} aria-disabled={blocked} onPointerMove={onPoint} onClick={(e) => onChoose(e.shiftKey)}
      className="group/window inline-flex h-[var(--ctl-l)] cursor-pointer items-center gap-2 whitespace-nowrap rounded-[var(--r-round)] bg-hover px-3 text-b text-text-2 transition-colors duration-[var(--dur)] aria-disabled:cursor-default aria-disabled:text-[var(--text-off)] aria-selected:bg-[var(--accent)] aria-selected:text-[var(--accent-ink)] motion-reduce:transition-none">
      <KindIcon size={16} />
      <span>
        {highlight(WINDOW_KINDS[kind].name, query).map(({ text, match }, index) => match ? <mark key={index} className="bg-transparent font-semibold text-inherit">{text}</mark> : <span key={index}>{text}</span>)}
        <span className="sr-only"> 창 더하기</span>
      </span>
      {openCount > 0 && <span className="text-xs text-text-3 group-aria-selected/window:text-inherit"><span className="sr-only">열린 창 </span>{openCount}</span>}
    </li>
  );
}
