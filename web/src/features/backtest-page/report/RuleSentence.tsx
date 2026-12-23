import { useMemo, useRef, useState } from "react";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { appendStatement, formatNumber, periodIn, setLiteral, setParamValue, type Located, type LocatedParam } from "../codeText";
import { PopoverFrame } from "../../overlay/PopoverFrame";
import { Popover } from "../../../ui/Popover";
import { figure } from "./phrase";
import { barUnitOf, EXITS, ruleSentence, type ExitCall, type Part, type RuleSentence, type Sentence, type Slot } from "./ruleSentence";

interface Props {
  analysis: ScriptAnalysis | null;
  located: Located | null;
  startedFrom: Located | null;
  current: boolean;
  waiting: boolean;
  analyze: ((source: string) => ScriptAnalysis) | null;
  onTune: (next: Located, merge: boolean) => void;
}

interface Dial {
  name: string;
  value: number;
  low: number;
  high: number;
  step: number;
  line: number;
  whole: boolean;
}

const nameOfParam = (param: LocatedParam) => param.label ?? param.name ?? `param ${param.id + 1}`;

const stepOf = (param: LocatedParam) => param.step ?? (Number.isInteger(param.low) && Number.isInteger(param.high) && Number.isInteger(param.value) ? 1 : (param.high - param.low) / 100);

const keyOf = (param: LocatedParam) => `${param.id}|${param.name ?? ""}|${param.low}|${param.high}`;

const lineOf = (source: string, offset: number) => source.slice(0, offset).split("\n").length;

function NumberField({ dial, disabled, onCommit }: { dial: Dial; disabled: boolean; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (typedText: string | null) => {
    const typed = Number(typedText);
    if (typedText === null || typedText.trim() === "" || !Number.isFinite(typed)) return;
    const next = Math.min(dial.high, Math.max(dial.low, dial.whole ? Math.round(typed) : typed));
    if (next !== dial.value) onCommit(next);
  };
  return (
    <input
      type="number"
      className="bt-field bt-num"
      aria-label={`${dial.name} 값`}
      min={dial.low}
      max={dial.high}
      step={dial.step}
      value={draft ?? formatNumber(dial.value)}
      disabled={disabled}
      onFocus={() => setDraft(formatNumber(dial.value))}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => {
        commit(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        commit(draft);
        setDraft(null);
      }}
    />
  );
}

function NumberChip({ dial, text, initial, current, onSet }: { dial: Dial; text: string; initial: number; current: boolean; onSet: (value: number, merge: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const drag = useRef<"idle" | "pressed" | "moving">("idle");
  const release = () => {
    drag.current = "idle";
  };
  const slide = (value: number) => {
    onSet(value, drag.current === "moving");
    if (drag.current === "pressed") drag.current = "moving";
  };
  const set = (value: number) => onSet(value, false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={anchor} type="button" className="bt-rule-number" aria-label={`${dial.name} ${formatNumber(dial.value)} 바꾸기`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        {text}
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label={dial.name} className="bt-param-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title: dial.name, aside: <span className="bt-muted bt-num">코드 {dial.line}번째 줄</span>, onClose: () => setOpen(false) }}>
            <div className="bt-param-body">
              <input type="range" aria-label={dial.name} min={dial.low} max={dial.high} step={dial.step} value={dial.value} disabled={!current} onPointerDown={() => (drag.current = "pressed")} onPointerUp={release} onPointerCancel={release} onBlur={release} onChange={(event) => slide(Number(event.target.value))} />
              <div className="bt-param-row bt-num">
                <span className="bt-muted">{formatNumber(dial.low)}</span>
                <NumberField dial={dial} disabled={!current} onCommit={set} />
                <span className="bt-muted">{formatNumber(dial.high)}</span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!current || dial.value === initial} onClick={() => set(initial)}>
                처음 값({formatNumber(initial)})으로 되돌리기
              </button>
            </div>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}

const literalsOf = (built: RuleSentence | null) =>
  new Map((built?.sentences ?? []).flatMap((sentence) => sentence.parts.flatMap((part) => (part.kind === "number" && part.slot.kind === "literal" ? [[part.slot.key, part.value] as const] : []))));

export function RuleSentenceView({ analysis, located, startedFrom, current, waiting, analyze, onTune }: Props) {
  const summary = analysis?.ok ? analysis.summary : null;
  const bar = barUnitOf(located ? (periodIn(located) ?? "1D") : "1D", (analysis?.ok ? analysis.strategy.minute : false) ?? false);
  const fresh = located !== null && current;
  const built = useMemo(() => (summary && fresh ? ruleSentence(located.source, summary, located, bar) : null), [summary, located, fresh, bar]);
  const [kept, setKept] = useState(built);
  if (built !== null && built !== kept) setKept(built);
  const shown = built ?? kept;
  const before = useMemo(() => literalsOf(summary && startedFrom ? ruleSentence(startedFrom.source, summary, startedFrom, bar) : null), [summary, startedFrom, bar]);
  if (!shown || !located) return null;
  const live = current && !waiting;
  const reads = (next: Located) => analyze === null || analyze(next.source).ok;
  const commit = (next: Located, merge: boolean) => {
    if (reads(next)) onTune(next, merge);
  };
  const initials = new Map(startedFrom?.params.map((param) => [keyOf(param), param.value] as const));
  const byId = new Map(located.params.map((param) => [param.id, param]));
  const paramChip = (id: number, label: string, key: string) => {
    const param = byId.get(id);
    if (!param) return <span key={key}>{label}</span>;
    const dial = { name: nameOfParam(param), value: param.value, low: param.low, high: param.high, step: stepOf(param), line: lineOf(located.source, param.range.start), whole: false };
    return <NumberChip key={key} dial={dial} text={label} initial={initials.get(keyOf(param)) ?? param.value} current={live} onSet={(value, merge) => commit(setParamValue(located, id, value), merge)} />;
  };
  const literalChip = (slot: Extract<Slot, { kind: "literal" }>, value: number, label: string, key: string) => {
    const dial = { name: slot.label, value, low: slot.low, high: slot.high, step: slot.step, line: lineOf(located.source, slot.range.start), whole: slot.whole };
    return <NumberChip key={key} dial={dial} text={label} initial={before.get(slot.key) ?? value} current={live} onSet={(next, merge) => commit(setLiteral(located, slot.range, next), merge)} />;
  };
  const part = (item: Part, at: number) => {
    if (item.kind === "text") return <span key={at}>{item.text}</span>;
    return item.slot.kind === "param" ? paramChip(item.slot.id, item.text, `${at}`) : literalChip(item.slot, item.value, item.text, `${at}`);
  };
  const row = (sentence: Sentence, index: number) => (
    <li key={index} data-line={sentence.line} data-kept={sentence.head ? "" : undefined}>
      {sentence.head && <b className="bt-rule-name">{sentence.head}</b>}
      {sentence.parts.map(part)}{" "}
    </li>
  );
  const added = (call: ExitCall) => appendStatement(located, `${call}(${EXITS.find((item) => item.call === call)!.initial})`);
  return (
    <div className="bt-rules" data-stale={current ? undefined : ""}>
      {!current && <p className="bt-stale-tag">고치기 전 전략 문장</p>}
      <ul aria-label="전략 규칙">
        {shown.sentences.map(row)}
        {shown.absent.length > 0 && (
          <li className="bt-rule-adds">
            {EXITS.filter((exit) => shown.absent.includes(exit.call)).map((exit) => (
              <button key={exit.call} type="button" className="btn btn-sm" disabled={!live || !reads(added(exit.call))} onClick={() => commit(added(exit.call), false)}>
                {exit.label} 넣기
              </button>
            ))}
          </li>
        )}
      </ul>
      {shown.asides.length > 0 && (
        <ul className="bt-rule-asides" aria-label="전략 조건">
          {shown.asides.map(row)}
        </ul>
      )}
      {shown.unplaced.length > 0 && (
        <p className="bt-rule-extra">
          <b className="bt-rule-name">그 밖의 숫자</b>
          {shown.unplaced.map((id) => {
            const param = byId.get(id);
            return param ? (
              <span key={id}>
                {nameOfParam(param)} {paramChip(id, figure(param.value), `u${id}`)}
              </span>
            ) : null;
          })}
        </p>
      )}
    </div>
  );
}
