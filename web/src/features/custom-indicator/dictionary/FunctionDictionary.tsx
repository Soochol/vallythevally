import { type DragEvent, type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { EmptyState } from "../../overlay/State";
import { Segmented } from "../../ui/Segmented";
import { rovingIndex } from "../../ui/roving";
import { ENTRIES, findEntry, searchDictionary } from "./dictionary";
import { ExampleChart } from "./ExampleChart";
import { FUNCTIONS } from "./functions";
import { MATERIALS } from "./materials";
import { RECIPES } from "./recipes";
import { SYNTAX } from "./syntax";
import { type DictionaryEntry, FUNCTION_GROUPS, MATERIAL_GROUPS, type RunExample, SNIPPET_MIME, type UnavailableEntry } from "./types";
import { UNAVAILABLE } from "./unavailable";
import "./dictionary.css";

export { SNIPPET_MIME };

type Tab = "do" | "fn" | "in";

const TABS = [{ value: "do", label: "예시" }, { value: "fn", label: "함수" }, { value: "in", label: "재료" }] as const;

interface Section {
  readonly title: string | null;
  readonly entries: readonly DictionaryEntry[];
}

const grouped = (groups: readonly string[], entries: readonly DictionaryEntry[]): Section[] => groups.map((title) => ({ title, entries: entries.filter((entry) => entry.group === title) }));

const SECTIONS: Record<Tab, readonly Section[]> = {
  do: [{ title: null, entries: RECIPES }],
  fn: grouped(FUNCTION_GROUPS, [...FUNCTIONS, ...SYNTAX]),
  in: grouped(MATERIAL_GROUPS, MATERIALS),
};

const tabOf = (entry: DictionaryEntry): Tab => (entry.kind === "recipe" ? "do" : entry.kind === "material" ? "in" : "fn");
const keyOf = (entry: DictionaryEntry) => `${entry.kind}:${entry.name}`;
const firstSentence = (text: string) => text.split(". ")[0]!.replace(/\.$/, "");

export interface FunctionDictionaryProps {
  runExample: RunExample;
  onInsert(entry: DictionaryEntry): void;
  onDragStart?(entry: DictionaryEntry): void;
  onDragEnd?(): void;
  reveal?: { readonly name: string } | null;
  initialTab?: Tab;
}

export function FunctionDictionary({ runExample, onInsert, onDragStart, onDragEnd, reveal = null, initialTab = "do" }: FunctionDictionaryProps) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<{ readonly key: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const searching = query.trim() !== "";

  const results = searching ? searchDictionary(query) : null;
  const sections: readonly Section[] = results ? [{ title: "하고 싶은 것", entries: results.recipes }, { title: "함수와 재료", entries: results.entries }] : SECTIONS[tab];
  const unavailable: readonly UnavailableEntry[] = results?.unavailable ?? [];
  const keys = [...sections.flatMap((section) => section.entries.map(keyOf)), ...unavailable.map((entry) => entry.name)];
  const tabStop = current !== null && keys.includes(current) ? current : keys[0];

  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];

  const show = (entry: DictionaryEntry) => {
    const key = keyOf(entry);
    setQuery("");
    setTab(tabOf(entry));
    setOpen(key);
    setCurrent(key);
    setRevealed({ key });
  };

  useEffect(() => {
    if (!reveal) return;
    const entry = findEntry(reveal.name);
    if (entry) show(entry);
    else if (UNAVAILABLE.some((one) => one.name === reveal.name)) setQuery(reveal.name);
  }, [reveal]);

  useLayoutEffect(() => {
    if (!revealed || !list.current) return;
    const row = rows().find((element) => element.dataset.row === revealed.key);
    if (row) list.current.scrollTop = row.offsetTop - list.current.offsetTop;
  }, [revealed]);

  const move = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") return;
    const all = rows();
    const at = all.indexOf(event.currentTarget);
    if (event.key === "ArrowUp" && at === 0) {
      event.preventDefault();
      input.current?.focus();
      return;
    }
    const target = rovingIndex(all.length, at, event.key);
    if (target === null) return;
    event.preventDefault();
    all[target]!.focus();
  };

  const rowKeys = (entry: DictionaryEntry) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      onInsert(entry);
    } else if (event.key === " ") {
      event.preventDefault();
      toggle(keyOf(entry));
    } else move(event);
  };

  const toggle = (key: string) => setOpen((now) => (now === key ? null : key));

  const startDrag = (entry: DictionaryEntry) => (event: DragEvent) => {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(SNIPPET_MIME, entry.insert);
    event.dataTransfer.setData("text/plain", entry.insert);
    onDragStart?.(entry);
  };

  const rowProps = (entry: DictionaryEntry) => {
    const key = keyOf(entry);
    return {
      role: "button",
      tabIndex: key === tabStop ? 0 : -1,
      "data-row": key,
      "aria-expanded": open === key,
      draggable: true,
      onClick: () => toggle(key),
      onKeyDown: rowKeys(entry),
      onFocus: () => setCurrent(key),
      onDragStart: startDrag(entry),
      onDragEnd,
    };
  };

  const detail = (entry: DictionaryEntry) => (
    <div className="fd-detail">
      {(entry.kind === "function" || entry.kind === "material" || entry.kind === "syntax") && <ExampleChart entry={entry} runExample={runExample} size="detail" />}
      {entry.kind !== "recipe" && <p>{entry.description}</p>}
      <p>{entry.use}</p>
      {entry.args.length > 0 && (
        <dl>
          {entry.args.map((arg) => (
            <div key={arg.name}>
              <dt>{arg.label}{(arg.name === "n" || arg.name === "k") && ` ${arg.name}`}</dt>
              <dd>{arg.help}{arg.optional && ` · 안 쓰면 ${arg.initial}`}</dd>
            </div>
          ))}
        </dl>
      )}
      <pre className="fd-code"><code>{entry.insert}</code></pre>
      {entry.synonyms.length > 0 && <p className="fd-words">비슷한 말 {entry.synonyms.join(", ")}</p>}
      <div className="fd-actions">
        {entry.kind !== "recipe" && <button type="button" className="btn btn-primary" onClick={() => onInsert(entry)}>코드에 넣기</button>}
        {entry.related.length > 0 && (
          <span className="fd-words">
            비슷한 것
            {entry.related.map((name) => {
              const other = ENTRIES.find((one) => one.name === name)!;
              return <button key={name} type="button" className="fd-related" onClick={() => show(other)}>{other.ko}</button>;
            })}
          </span>
        )}
      </div>
    </div>
  );

  const item = (entry: DictionaryEntry) => {
    const key = keyOf(entry);
    const expanded = open === key;
    return (
      <div key={key} className="fd-entry" data-open={expanded || undefined}>
        {entry.kind === "recipe" ? (
          <div className="fd-recipe">
            <div className="fd-recipe-row" {...rowProps(entry)}>
              <ExampleChart entry={entry} runExample={runExample} size="row" />
              <span>
                <b>{entry.ko}</b>
                <span>{entry.description}</span>
              </span>
            </div>
            <button type="button" className="btn btn-sm" aria-label={`${entry.ko} 넣기`} onClick={() => onInsert(entry)}>넣기</button>
          </div>
        ) : (
          <div className="fd-row" {...rowProps(entry)}>
            <b>{entry.ko}</b>
            <code>{entry.signature}</code>
            {!expanded && <span>{firstSentence(entry.description)}</span>}
          </div>
        )}
        {expanded && detail(entry)}
      </div>
    );
  };

  return (
    <section className="fd" aria-label="함수 사전">
      <div className="fd-top">
        <input
          ref={input}
          className="fd-search"
          type="search"
          value={query}
          placeholder="함수 사전에서 찾기: 신고가, 골든크로스…"
          aria-label="함수 사전에서 찾기"
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(null);
          }}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            rows()[0]?.focus();
          }}
        />
        <div className="fd-tabs">
          <Segmented<Tab>
            label="함수 사전 갈래"
            variant="plain"
            options={TABS}
            value={searching ? null : tab}
            mode="pressed"
            onChange={(next) => {
              setTab(next);
              setQuery("");
              if (list.current) list.current.scrollTop = 0;
            }}
          />
          <span className="fd-note">끌어서 코드나 차트에</span>
        </div>
      </div>
      <div ref={list} className="fd-list">
        {sections.filter((section) => section.entries.length > 0).map((section) => (
          <div key={section.title ?? "all"} className="fd-group">
            {section.title !== null && <h3>{section.title}</h3>}
            {section.entries.map(item)}
          </div>
        ))}
        {unavailable.length > 0 && (
          <div className="fd-group">
            <h3>지표에서 쓸 수 없음</h3>
            {unavailable.map((entry) => (
              <div key={entry.name} className="fd-row fd-unavailable" data-row={entry.name} tabIndex={entry.name === tabStop ? 0 : -1} onFocus={() => setCurrent(entry.name)} onKeyDown={move}>
                <b>{entry.ko}</b>
                <code>{entry.name}</code>
                <p>{entry.reason}</p>
              </div>
            ))}
          </div>
        )}
        {keys.length === 0 && <EmptyState title={`"${query.trim()}"에 맞는 설명이 없습니다`}>"평균", "신고가", "프로그램"처럼 짧게 찾아보세요.</EmptyState>}
      </div>
    </section>
  );
}
