import { type DragEvent, type KeyboardEvent, useRef, useState } from "react";
import { EmptyState } from "../../overlay/State";
import { Segmented } from "../../ui/Segmented";
import { rovingIndex } from "../../ui/roving";
import { searchDictionary } from "./dictionary";
import { ExampleChart } from "./ExampleChart";
import { FUNCTIONS } from "./functions";
import { MATERIALS } from "./materials";
import { RECIPES } from "./recipes";
import { SYNTAX } from "./syntax";
import { type DictionaryEntry, FUNCTION_GROUPS, MATERIAL_GROUPS, RECIPE_GROUPS, type RunExample, SNIPPET_MIME, type UnavailableEntry } from "./types";
import "./dictionary.css";

export { SNIPPET_MIME };

type Tab = "do" | "fn" | "in";

const TABS = [{ value: "do", label: "예시" }, { value: "fn", label: "함수" }, { value: "in", label: "재료" }] as const;

interface Section {
  readonly title: string;
  readonly entries: readonly DictionaryEntry[];
}

const grouped = (groups: readonly string[], entries: readonly DictionaryEntry[]): Section[] => groups.map((title) => ({ title, entries: entries.filter((entry) => entry.group === title) }));

const SECTIONS: Record<Tab, readonly Section[]> = {
  do: grouped(RECIPE_GROUPS, RECIPES),
  fn: grouped(FUNCTION_GROUPS, [...FUNCTIONS, ...SYNTAX]),
  in: grouped(MATERIAL_GROUPS, MATERIALS),
};

const keyOf = (entry: DictionaryEntry) => `${entry.kind}:${entry.name}`;

function Signature({ text }: { text: string }) {
  const open = text.indexOf("(");
  return open <= 0 ? <code>{text}</code> : <code aria-label={text}><span>{text.slice(0, open)}</span><i>{text.slice(open)}</i></code>;
}

export interface FunctionDictionaryProps {
  runExample: RunExample;
  onInsert(entry: DictionaryEntry): void;
  onDragStart?(entry: DictionaryEntry): void;
  onDragEnd?(): void;
  initialTab?: Tab;
}

export function FunctionDictionary({ runExample, onInsert, onDragStart, onDragEnd, initialTab = "do" }: FunctionDictionaryProps) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const searching = query.trim() !== "";

  const results = searching ? searchDictionary(query) : null;
  const sections: readonly Section[] = results ? [{ title: "예시", entries: results.recipes }, { title: "함수와 재료", entries: results.entries }] : SECTIONS[tab];
  const unavailable: readonly UnavailableEntry[] = results?.unavailable ?? [];
  const keys = [...sections.flatMap((section) => section.entries.map(keyOf)), ...unavailable.map((entry) => entry.name)];
  const tabStop = current !== null && keys.includes(current) ? current : keys[0];

  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];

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
    } else move(event);
  };

  const startDrag = (entry: DictionaryEntry) => (event: DragEvent) => {
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(SNIPPET_MIME, entry.insert);
    event.dataTransfer.setData("text/plain", entry.insert);
    onDragStart?.(entry);
  };

  const row = (entry: DictionaryEntry) => {
    const key = keyOf(entry);
    const recipe = entry.kind === "recipe";
    return (
      <div
        key={key}
        className="fd-row"
        role="group"
        aria-label={entry.ko}
        tabIndex={key === tabStop ? 0 : -1}
        data-row={key}
        draggable
        onKeyDown={rowKeys(entry)}
        onFocus={() => setCurrent(key)}
        onDragStart={startDrag(entry)}
        onDragEnd={onDragEnd}
      >
        <div className="fd-name">
          <b>{entry.ko}</b>
          {recipe && <ExampleChart entry={entry} runExample={runExample} />}
        </div>
        <div className="fd-what">
          {recipe ? <code className="fd-source">{entry.insert}</code> : (
            <div className="fd-code-line">
              <Signature text={entry.signature} />
              {entry.note && <small>{entry.note}</small>}
            </div>
          )}
          {entry.description !== entry.ko && <p>{entry.description}</p>}
        </div>
        <button type="button" className="btn btn-sm btn-primary fd-put" tabIndex={-1} aria-label={`${entry.ko} 넣기`} onClick={() => onInsert(entry)}>넣기</button>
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
          onChange={(event) => setQuery(event.target.value)}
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
          <div key={section.title} className="fd-group">
            <h3>{section.title}</h3>
            {section.entries.map(row)}
          </div>
        ))}
        {unavailable.length > 0 && (
          <div className="fd-group">
            <h3>지표에서 쓸 수 없음</h3>
            {unavailable.map((entry) => (
              <div key={entry.name} className="fd-row fd-unavailable" data-row={entry.name} tabIndex={entry.name === tabStop ? 0 : -1} onFocus={() => setCurrent(entry.name)} onKeyDown={move}>
                <div className="fd-name"><b>{entry.ko}</b></div>
                <div className="fd-what">
                  <code>{entry.name}</code>
                  <p>{entry.reason}</p>
                </div>
              </div>
            ))}
          </div>
        )}
        {keys.length === 0 && <EmptyState title={`"${query.trim()}"에 맞는 설명이 없습니다`}>"평균", "신고가", "프로그램"처럼 짧게 찾아보세요.</EmptyState>}
      </div>
    </section>
  );
}
