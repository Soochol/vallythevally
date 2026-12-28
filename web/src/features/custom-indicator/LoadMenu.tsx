import { type KeyboardEvent, type RefObject, useId, useMemo, useState } from "react";
import type { LibraryEntry } from "../../stores/customIndicators";
import { CopyIcon, PlusIcon, TrashIcon } from "../../ui/icons";
import { Popover } from "../../ui/Popover";
import { FINDER_CATEGORIES, MINE_CATEGORY } from "../indicator-command/finderModel";
import { PopoverFrame, PopSearchField } from "../overlay/PopoverFrame";
import { highlight, normalizeQuery } from "../search/highlight";
import { loadItems, type LoadChart, type LoadItem, type MineItem } from "./loadItems";
import "./loadMenu.css";

export interface LoadMenuProps {
  readonly anchor: RefObject<HTMLElement | null>;
  readonly entries: readonly LibraryEntry[];
  readonly chart: LoadChart | null;
  readonly removed: string | null;
  onRestore(): void;
  onOpen(item: LoadItem): void;
  onNew(): void;
  onCopy(item: MineItem): void;
  onRemove(item: MineItem): void;
  onClose(): void;
}

const refusedOf = (item: LoadItem) => (item.type === "builtin" ? item.refused : null);

function Marked({ text, query }: { text: string; query: string }) {
  return highlight(text, normalizeQuery(query)).map((segment, index) => (segment.match ? <mark key={index}>{segment.text}</mark> : segment.text));
}

export function LoadMenu({ anchor, entries, chart, removed, onRestore, onOpen, onNew, onCopy, onRemove, onClose }: LoadMenuProps) {
  const ids = useId();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const { mine, builtin } = useMemo(() => loadItems(entries, chart, query), [entries, chart, query]);
  const rows: readonly LoadItem[] = [...mine, ...builtin];
  const current = rows[Math.min(at, rows.length - 1)];
  const idOf = (item: LoadItem) => `${ids}-${item.key}`;

  const move = (to: number) => {
    const next = Math.max(0, Math.min(rows.length - 1, to));
    setAt(next);
    if (rows[next]) document.getElementById(idOf(rows[next]))?.scrollIntoView?.({ block: "nearest" });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(Math.min(at, rows.length - 1) + (event.key === "ArrowDown" ? 1 : -1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (current && !refusedOf(current)) onOpen(current);
    }
  };

  const row = (item: LoadItem) => {
    const refused = refusedOf(item);
    return (
      <li key={item.key} className="ci-load-row" data-current={item === current || undefined} onPointerMove={() => setAt(rows.indexOf(item))}>
        <button type="button" id={idOf(item)} className="ci-load-open" disabled={refused !== null} onClick={() => onOpen(item)}>
          <b><Marked text={item.name} query={query} /></b>
          <span>{refused ?? <Marked text={item.description} query={query} />}</span>
          <em>{item.onChart ? "차트에 있음" : item.type === "mine" ? item.when : ""}</em>
        </button>
        {item.type === "mine" && (
          <span className="ci-load-actions" data-icon-tooltips="">
            <button type="button" className="icon-btn" aria-label={`${item.name} 복사`} title="복사" onClick={() => onCopy(item)}><CopyIcon size={14} /></button>
            <button type="button" className="icon-btn" aria-label={`${item.name} 지우기`} title="지우기" onClick={() => onRemove(item)}><TrashIcon size={14} /></button>
          </span>
        )}
      </li>
    );
  };

  const section = (label: string, items: readonly LoadItem[]) => items.length > 0 && (
    <section key={label} aria-label={label}>
      <h3>{label}</h3>
      <ul>{items.map(row)}</ul>
    </section>
  );

  return (
    <Popover anchor={anchor} placement="bottom" className="ci-load" role="dialog" aria-label="지표 불러오기" blockChartKeys onClose={onClose}>
      <PopoverFrame head={{
        search: (
          <PopSearchField
            ref={(node) => node?.setAttribute("autofocus", "")}
            aria-label="불러올 지표 찾기"
            aria-activedescendant={current ? idOf(current) : undefined}
            placeholder="이름과 설명에서 찾기"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setAt(0);
            }}
            onKeyDown={onKeyDown}
          />
        ),
      }}
        footer={(
          <>
            <button type="button" className="btn btn-sm btn-ghost" onClick={onNew}><PlusIcon size={14} />새로 만들기</button>
            {removed !== null && (
              <span className="ci-load-removed">
                <span role="status">‘{removed}’ 지움</span>
                <button type="button" className="btn btn-sm btn-ghost" onClick={onRestore}>되돌리기</button>
              </span>
            )}
          </>
        )}>
        {section(MINE_CATEGORY, mine)}
        {FINDER_CATEGORIES.map((group) => section(group, builtin.filter((item) => item.group === group)))}
        {rows.length === 0 && <p className="ci-load-empty">찾는 지표가 없습니다</p>}
      </PopoverFrame>
    </Popover>
  );
}
