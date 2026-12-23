import { useMemo, useRef, useState } from "react";
import type { ScriptAnalysis } from "../../../wasm/script/script";
import { PopoverFrame } from "../../overlay/PopoverFrame";
import { Popover } from "../../../ui/Popover";
import { formatNumber, type Located, type LocatedParam } from "../codeText";
import { ruleSentence, type Rule } from "./ruleSentence";

interface Props {
  analysis: ScriptAnalysis | null;
  analyze: ((source: string) => ScriptAnalysis) | null;
  located: Located | null;
  startedFrom: Located | null;
  current: boolean;
  onSet: (id: number, value: number) => void;
}

const nameOfParam = (param: LocatedParam) => param.label ?? param.name ?? `param ${param.id + 1}`;

const stepOf = (param: LocatedParam) => param.step ?? (Number.isInteger(param.low) && Number.isInteger(param.high) && Number.isInteger(param.value) ? 1 : (param.high - param.low) / 100);

const keyOf = (param: LocatedParam) => `${param.id}|${param.name ?? ""}|${param.low}|${param.high}`;

const lineOf = (source: string, offset: number) => source.slice(0, offset).split("\n").length;

function NumberField({ name, param, disabled, onCommit }: { name: string; param: LocatedParam; disabled: boolean; onCommit: (value: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string | null) => {
    const typed = Number(text);
    if (text === null || text.trim() === "" || !Number.isFinite(typed)) return;
    const next = Math.min(param.high, Math.max(param.low, typed));
    if (next !== param.value) onCommit(next);
  };
  return (
    <input
      type="number"
      className="bt-field bt-num"
      aria-label={`${name} 값`}
      min={param.low}
      max={param.high}
      step={stepOf(param)}
      value={draft ?? formatNumber(param.value)}
      disabled={disabled}
      onFocus={() => setDraft(formatNumber(param.value))}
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

function ParamChip({ param, text, initial, source, current, onSet }: { param: LocatedParam; text: string; initial: number; source: string; current: boolean; onSet: (value: number) => void }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const name = nameOfParam(param);
  return (
    <>
      <button ref={anchor} type="button" className="bt-rule-number bt-num" aria-label={`${name} ${text} 바꾸기`} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        {text}
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label={name} className="bt-param-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title: name, aside: <span className="bt-muted bt-num">코드 {lineOf(source, param.range.start)}번째 줄</span>, onClose: () => setOpen(false) }}>
            <div className="bt-param-body">
              <input type="range" aria-label={name} min={param.low} max={param.high} step={stepOf(param)} value={param.value} disabled={!current} onChange={(event) => onSet(Number(event.target.value))} />
              <div className="bt-param-row bt-num">
                <span className="bt-muted">{formatNumber(param.low)}</span>
                <NumberField name={name} param={param} disabled={!current} onCommit={onSet} />
                <span className="bt-muted">{formatNumber(param.high)}</span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" disabled={!current || param.value === initial} onClick={() => onSet(initial)}>
                처음 값({formatNumber(initial)})으로 되돌리기
              </button>
            </div>
          </PopoverFrame>
        </Popover>
      )}
    </>
  );
}

export function RuleSentenceView({ analysis, analyze, located, startedFrom, current, onSet }: Props) {
  const summary = analysis?.ok ? analysis.summary : null;
  const fresh = located !== null && current;
  const built = useMemo(() => (summary && analyze && fresh ? ruleSentence(summary, located, analyze) : null), [summary, analyze, located, fresh]);
  const [kept, setKept] = useState(built);
  if (built !== null && built !== kept) setKept(built);
  const shown = built ?? kept;
  if (!shown || !located) return null;
  const initials = new Map(startedFrom?.params.map((param) => [keyOf(param), param.value] as const));
  const byId = new Map(located.params.map((param) => [param.id, param]));
  const chip = (id: number, text: string, key: string) => {
    const param = byId.get(id);
    if (!param) return <span key={key}>{text}</span>;
    return <ParamChip key={key} param={param} text={text} initial={initials.get(keyOf(param)) ?? param.value} source={located.source} current={current} onSet={(value) => onSet(id, value)} />;
  };
  const row = (rule: Rule, index: number) => (
    <li key={index} data-line={rule.line} data-aside={rule.aside ? "" : undefined}>
      {rule.head && <b className="bt-rule-name">{rule.head}</b>}
      <span>{rule.parts.map((part, at) => (part.kind === "text" ? <span key={at}>{part.text}</span> : chip(part.id, part.text, `${at}`)))}</span>
    </li>
  );
  return (
    <div className="bt-rules">
      <ul aria-label="전략 규칙">{shown.rules.map(row)}</ul>
      {shown.unplaced.length > 0 && (
        <p className="bt-rule-extra">
          <b className="bt-rule-name">그 밖의 숫자</b>
          {shown.unplaced.map((id) => {
            const param = byId.get(id);
            return param ? (
              <span key={id}>
                {nameOfParam(param)} {chip(id, formatNumber(param.value), `u${id}`)}
              </span>
            ) : null;
          })}
        </p>
      )}
    </div>
  );
}
