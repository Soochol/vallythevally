import { type ReactNode, useEffect, useRef, useState } from "react";
import type { LeftOutCondition } from "../../../api/generated/LeftOutCondition";
import { CloseIcon } from "../../../ui/icons";
import { leftOutText } from "../fromScreen/origin";
import { CodeCondition, type CodeReader } from "./CodeCondition";
import { MarkPicture } from "./MarkPicture";
import { plainText, rowsOf, type ConditionItem, type ConditionRow, type Part, type RuleBoard } from "./ruleSentence";

const SHOWN_LINES = 4;

const linesIn = (item: ConditionItem) => (item.kind === "one" ? 1 : item.rows.length);

function folded(items: ConditionItem[]): ConditionItem[] {
  let taken = 0;
  const end = items.findIndex((item, at) => {
    taken += linesIn(item);
    return at > 0 && taken > SHOWN_LINES;
  });
  return end < 0 ? items : items.slice(0, end);
}

interface Props {
  buy: RuleBoard["buy"];
  render: (part: Part, key: string) => ReactNode;
  reader: CodeReader;
  removable: (next: string) => boolean;
  onRemove: (next: string) => void;
  extra: ReactNode;
  leftOut: readonly LeftOutCondition[];
  source: ReactNode;
}

export function BuyConditions({ buy, render, reader, removable, onRemove, extra, leftOut, source }: Props) {
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const removed = useRef<number | null>(null);
  const rows = rowsOf(buy.items);
  const shown = open ? buy.items : folded(buy.items);
  const hidden = rows.length - rowsOf(shown).length;
  const foldable = hidden > 0 || folded(buy.items).length < buy.items.length;

  useEffect(() => {
    const at = removed.current;
    if (at === null) return;
    removed.current = null;
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button[data-remove]:not(:disabled)") ?? [])];
    const next = buttons.find((button) => Number(button.dataset.remove) >= at) ?? buttons.at(-1);
    (next ?? list.current)?.focus();
  }, [buy]);

  const row = (item: ConditionRow) => {
    const at = rows.indexOf(item);
    const written = item.parts ? plainText(item.parts) : item.code;
    const next = item.without;
    return (
      <li key={item.key} className="bt-condition" data-line={item.at.line}>
        <MarkPicture mark={item.mark} />
        {item.parts ? <span className="bt-condition-text">{item.parts.map((part, index) => render(part, `${index}`))}</span> : <CodeCondition row={item} reader={reader} />}
        {next !== null && (
          <button
            type="button"
            className="bt-condition-remove"
            aria-label={`${written} 빼기`}
            data-remove={at}
            disabled={!removable(next)}
            onClick={() => {
              removed.current = at;
              onRemove(next);
            }}
          >
            <CloseIcon />
          </button>
        )}
      </li>
    );
  };

  return (
    <section className="bt-buy" aria-label="사는 조건">
      <header className="bt-side-top">
        <h3>살 때</h3>
        {buy.items.length > 1 && <small>모두 맞으면</small>}
        {buy.fill && <span className="bt-fill">{render(buy.fill, "fill")}에 삼</span>}
      </header>
      <ul className="bt-conditions" aria-label="살 조건 목록" ref={list} tabIndex={-1}>
        {shown.map((item) =>
          item.kind === "one" ? (
            row(item.row)
          ) : (
            <li key={item.rows[0]!.key} className="bt-any">
              <small>하나라도</small>
              <ul>{item.rows.map(row)}</ul>
            </li>
          ),
        )}
        {buy.kept.map((line) => (
          <li key={line.line} className="bt-kept" data-line={line.line}>
            <b className="bt-rule-name">{line.head}</b>
            {plainText(line.parts)}
          </li>
        ))}
        {leftOut.map((item, at) => (
          <li key={`left-${at}`} className="bt-left-out">
            {leftOutText(item)}
          </li>
        ))}
      </ul>
      {foldable && (
        <button type="button" className="btn btn-ghost btn-sm bt-more" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
          {open ? "접기" : `${hidden}개 더 보기`}
        </button>
      )}
      {buy.holding.length > 0 && <p className="bt-holding">{buy.holding.map((part, index) => render(part, `${index}`))}</p>}
      {extra}
      {source}
    </section>
  );
}
