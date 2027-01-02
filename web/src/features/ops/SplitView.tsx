import { type ReactNode, useEffect, useRef } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";

interface SplitViewProps {
  readonly list: ReactNode;
  readonly detail: ReactNode;
  readonly opened: boolean;
  onBack(): void;
}

export function SplitView({ list, detail, opened, onBack }: SplitViewProps) {
  const phone = !useMediaQuery(DESKTOP_QUERY);
  const listPane = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const wasOpened = useRef(opened);
  useEffect(() => {
    if (wasOpened.current === opened) return;
    wasOpened.current = opened;
    if (!phone) return;
    if (opened) back.current?.focus();
    else listPane.current?.querySelector<HTMLElement>("[aria-current=true]")?.focus();
  }, [opened, phone]);
  return (
    <div className={phone ? "ops-split" : "page-split ops-split"}>
      <div ref={listPane} className="ops-list" hidden={phone && opened}>{list}</div>
      <div className="ops-detail" hidden={phone && !opened}>
        {phone && <button ref={back} type="button" className="btn-ghost btn-lg ops-back" onClick={onBack}>목록으로</button>}
        {detail}
      </div>
    </div>
  );
}

export type RowTone = "warn" | "ok";

interface SplitRowProps {
  readonly title: string;
  readonly state: string;
  readonly tone?: RowTone | undefined;
  readonly detail: ReactNode;
  readonly aside: ReactNode;
  readonly current: boolean;
  readonly lead?: ReactNode;
  onSelect(): void;
}

export function SplitRow({ title, state, tone, detail, aside, current, lead, onSelect }: SplitRowProps) {
  return (
    <li className={lead === undefined ? undefined : "ops-row-led"}>
      {lead}
      <button type="button" className="ops-row" aria-current={current ? "true" : undefined} onClick={onSelect}>
        <span className="ops-row-line">
          <strong>{title}</strong>
          <small data-tone={tone}>{state}</small>
        </span>
        <span className="ops-row-line">
          <small>{detail}</small>
          <small>{aside}</small>
        </span>
      </button>
    </li>
  );
}
