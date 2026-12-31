import { useLayoutEffect, useRef, useState } from "react";
import type { ScreenerFunnel } from "../../api/generated/ScreenerFunnel";
import { useScreenerRowsStore } from "../../stores/screenerRows";
import { PlusIcon } from "../../ui/icons";
import { clausesOf, JOIN_LABEL } from "../screen-dialog/clauses";
import { errorText, fieldName, presetsOf } from "../screen-dialog/ConditionFields";
import { FULL_CONDITIONS, pickCondition } from "../screen-dialog/conditionPick";
import { checkCondition, editCondition, kindChoiceOf, MAX_CONDITIONS, removeCondition, type ScreenDraft } from "../screen-dialog/screenForm";
import { conditionSentence, conditionWords, isNumberWord, mainNumber, withNumber } from "./conditionWords";
import { hasBrokenLine, rowCounts } from "./conditionRowModel";
import { useCustomContext } from "./customContext";
import { openIndicatorCode } from "./indicatorCodeLink";
import { type KindPick, KindSearch } from "./KindSearch";
import { RowNumber } from "./RowNumber";
import type { LineCode } from "./useConditionCode";
import { useFullRefusal } from "./useFullRefusal";
import { useShortPanel } from "./useShortPanel";
import "./condition-rows.css";

const count = (n: number) => n.toLocaleString("ko-KR");

export interface ConditionRowsProps {
  readonly windowKey: string;
  readonly screenId: string;
  readonly draft: ScreenDraft;
  readonly offKeys: readonly number[];
  readonly funnel: ScreenerFunnel | null;
  readonly total: number | null;
  readonly settling: boolean;
  readonly past: boolean;
  readonly locked: boolean;
  readonly code?: LineCode;
  onChange(change: (draft: ScreenDraft) => ScreenDraft): void;
}

export function ConditionRows({ windowKey, screenId, draft, offKeys, funnel, total, settling, past, locked, code, onChange }: ConditionRowsProps) {
  const root = useRef<HTMLDivElement>(null);
  const adder = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [focusing, setFocusing] = useState<{ readonly key: number; readonly field: string | null } | null>(null);
  const short = useShortPanel(root);
  const folded = useScreenerRowsStore((s) => s.folded[windowKey]) ?? short;
  const { setFolded, toggleLine } = useScreenerRowsStore.getState();
  const custom = useCustomContext("choices");
  const refusal = useFullRefusal(draft);
  const full = draft.conditions.length >= MAX_CONDITIONS;
  const joined = new Set(clausesOf(draft).flatMap((clause) => clause.slice(1).map((line) => line.key)));
  const counts = rowCounts(draft, offKeys, funnel, total);
  const unit = past ? "건" : "종목";
  const countTitle = past ? "이 조건까지 검색된 건수" : "이 조건까지 검색된 종목 수";

  useLayoutEffect(() => {
    if (focusing === null || folded) return;
    const row = root.current?.querySelector(`[data-cond-key="${focusing.key}"]`);
    if (!row) return;
    setFocusing(null);
    const input = focusing.field === null ? null : row.querySelector<HTMLInputElement>(`[data-row-number="${CSS.escape(focusing.field)}"]`);
    (input ?? row.querySelector<HTMLInputElement>("[data-row-number]"))?.focus();
  }, [focusing, folded, draft]);

  const add = (pick: KindPick) => {
    setQuery(null);
    const picked = pickCondition(draft, { add: draft.conditions.at(-1)?.period ?? "D" }, pick);
    if (!picked.ok) return refusal.refuse();
    const line = picked.draft.conditions.find((held) => held.key === picked.key);
    onChange((held) => {
      const next = pickCondition(held, { add: held.conditions.at(-1)?.period ?? "D" }, pick);
      return next.ok ? next.draft : held;
    });
    setFolded(windowKey, false);
    setFocusing({ key: picked.key, field: line ? mainNumber(conditionWords(line))?.field ?? null : null });
  };
  const nameOf = (indicatorId: string) => custom.shelf.entries.find((entry) => entry.id === indicatorId)?.name;

  return (
    <div ref={root} data-chart-control data-cond-rows data-folded={folded || undefined} data-settling={settling || undefined} className="cond-rows">
      {draft.conditions.length > 0 && (
        <ol aria-label="찾는 조건">
          {draft.conditions.map((line, index) => {
            const words = conditionWords(line, line.kind === "custom_indicator" ? nameOf(line.indicatorId) : undefined);
            const sentence = conditionSentence(words);
            const off = offKeys.includes(line.key);
            const checked = checkCondition(line, custom);
            const kind = kindChoiceOf(line);
            const errors = checked.ok ? {} : checked.errors;
            const { reached, without } = counts.get(line.key) ?? { reached: null, without: null };
            if (folded) {
              const main = mainNumber(words);
              return (
                <li key={line.key} data-cond-key={line.key} data-off={off || undefined}>
                  <button
                    type="button"
                    className={main === null ? "cond-fold" : "cond-fold cond-number"}
                    data-hover-tooltip
                    title={sentence}
                    onClick={() => {
                      setFolded(windowKey, false);
                      setFocusing({ key: line.key, field: main?.field ?? null });
                    }}
                  >
                    {main === null ? sentence : `${main.value}${main.unit}`}
                  </button>
                </li>
              );
            }
            return (
              <li key={line.key} data-cond-key={line.key} data-off={off || undefined} data-broken={hasBrokenLine(checked) || undefined}>
                <button
                  type="button"
                  className="cond-dot"
                  data-hover-tooltip
                  aria-pressed={!off}
                  aria-label={`${sentence} ${off ? "켜기" : "잠시 끄기"}`}
                  title={off ? "켜기" : "잠시 끄기"}
                  disabled={locked}
                  onClick={() => toggleLine(windowKey, screenId, line.key)}
                />
                <span className="cond-words">
                  {joined.has(line.key) && <em>{JOIN_LABEL.or}</em>}
                  {words.map((word, at) =>
                    isNumberWord(word) ? (
                      <RowNumber
                        key={word.field}
                        field={word.field}
                        label={`${index + 1}번 조건 ${fieldName(kind, word.field)}`}
                        value={word.value}
                        unit={word.unit}
                        presets={presetsOf(kind, word.field).values(line.period)}
                        error={errors[word.field] === undefined ? undefined : errorText(kind, word.field, errors[word.field]!)}
                        disabled={locked}
                        onChange={(value) => onChange((held) => {
                          const now = held.conditions.find((other) => other.key === line.key);
                          return now ? editCondition(held, withNumber(now, word.field, value)) : held;
                        })}
                      />
                    ) : (
                      <span key={`${at}${word}`}>{word}</span>
                    ),
                  )}
                </span>
                <button
                  type="button"
                  className="cond-drop"
                  data-hover-tooltip
                  disabled={locked}
                  title={without === null ? "누르면 이 조건이 빠집니다" : `이 조건을 빼면 검색되는 ${past ? "건수" : "종목 수"} · 누르면 빠집니다`}
                  aria-label={`${sentence} 빼기`}
                  onClick={() => onChange((held) => removeCondition(held, line.key))}
                >
                  {without === null ? "빼기" : `빼면 ${count(without)}`}
                </button>
                <span className="cond-count" data-hover-tooltip title={reached === null ? undefined : countTitle}>
                  {reached !== null && <><b>{count(reached)}</b>{unit}</>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      <div className="cond-tools">
        <button
          ref={adder}
          type="button"
          aria-label="조건 더하기"
          aria-haspopup="dialog"
          aria-expanded={query !== null}
          disabled={locked || full}
          title={full ? FULL_CONDITIONS : undefined}
          onClick={() => setQuery("")}
        >
          <PlusIcon size={12} />조건
        </button>
        {draft.conditions.length > 0 && <button type="button" aria-expanded={!folded} onClick={() => setFolded(windowKey, !folded)}>{folded ? "펼치기" : "접기"}</button>}
      </div>
      {query !== null && (
        <KindSearch
          label="조건 추가"
          anchor={adder}
          query={query}
          custom={custom}
          create={{ label: "코드로 새로 만들기", run: () => { setQuery(null); if (code) code.create(); else openIndicatorCode({ indicatorId: null, window: null }); } }}
          onQuery={setQuery}
          onPick={add}
          onClose={() => setQuery(null)}
        />
      )}
      {refusal.refused && <p role="alert" className="cond-note">{FULL_CONDITIONS}</p>}
    </div>
  );
}
