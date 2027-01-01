import { useEffect, useRef, useState } from "react";
import { Menu } from "../../menu/Menu";
import { Select } from "../../menu/Select";
import { tagName } from "../journalTags";
import { formatMinutes } from "../journalEngine";
import { numberInRange, RULE_NUMBER_RANGE, RULE_TIME_CHOICES, type AddWhen, type NumberRange, type RuleSpec } from "./ruleModel";
import { ADD_WHEN_LABEL, patternLabel } from "./ruleText";

export interface RuleChoices {
  readonly tags: readonly string[];
  readonly symbols: readonly (readonly [string, string])[];
}

interface Option<T> {
  readonly value: T;
  readonly label: string;
}

function NumberField({ label, value, range, onChange }: { label: string; value: number; range: NumberRange; onChange(value: number): void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const invalid = !numberInRange(draft.trim() === "" ? Number.NaN : Number(draft), range);
  return (
    <input
      type="number"
      className="ui-field jrn-rule-number"
      aria-label={label}
      aria-invalid={invalid}
      title={invalid ? `${range.min}부터 ${range.max}까지 넣을 수 있습니다` : undefined}
      min={range.min}
      max={range.max}
      step={range.step}
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
        const next = Number(event.target.value);
        if (event.target.value.trim() !== "" && numberInRange(next, range)) onChange(next);
      }}
      onBlur={() => setDraft(String(value))}
    />
  );
}

function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: readonly Option<T>[]; onChange(value: T): void }) {
  return <Select label={label} value={value} options={options} onChange={onChange} className="jrn-rule-choice" />;
}

function PickSeveral({ label, picked, options, onChange }: { label: string; picked: readonly string[]; options: readonly Option<string>[]; onChange(picked: readonly string[]): void }) {
  const root = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const rest = options.filter(({ value }) => !picked.includes(value));
  return (
    <>
      {picked.map((value) => {
        const name = options.find((option) => option.value === value)?.label ?? value;
        return (
          <button key={value} type="button" className="jrn-rule-choice" aria-label={`${name} 빼기`} onClick={() => onChange(picked.filter((other) => other !== value))}>
            {name}
            <i aria-hidden="true">✕</i>
          </button>
        );
      })}
      {rest.length > 0 && (
        <span ref={root}>
          <button type="button" className="jrn-rule-choice" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
            {picked.length === 0 ? label : "＋"}
          </button>
          {open && (
            <Menu
              label={label}
              root={root}
              items={rest.map((option) => ({ kind: "action", label: option.label, onSelect: () => onChange([...picked, option.value]) }))}
              onClose={() => setOpen(false)}
            />
          )}
        </span>
      )}
    </>
  );
}

const timeOptions = (minutes: readonly number[], current: number): readonly Option<number>[] =>
  [...new Set([...minutes, current])].sort((a, b) => a - b).map((minute) => ({ value: minute, label: formatMinutes(minute) }));

const HOURS_MODES = [{ value: "only", label: "에만 사기" }, { value: "never", label: "에는 사지 않기" }] as const;
const ADD_WHENS = (Object.keys(ADD_WHEN_LABEL) as AddWhen[]).map((value) => ({ value, label: ADD_WHEN_LABEL[value] }));

export function RuleSentence({ spec, choices, onChange }: { spec: RuleSpec; choices: RuleChoices; onChange(spec: RuleSpec): void }) {
  switch (spec.kind) {
    case "hours":
      return (
        <>
          <Choice label="시작 시각" value={spec.from} options={timeOptions(RULE_TIME_CHOICES.filter((minute) => minute < spec.to), spec.from)} onChange={(from) => onChange({ ...spec, from })} />
          <span>~</span>
          <Choice label="끝 시각" value={spec.to} options={timeOptions(RULE_TIME_CHOICES.filter((minute) => minute > spec.from), spec.to)} onChange={(to) => onChange({ ...spec, to })} />
          <Choice label="사기 또는 사지 않기" value={spec.mode} options={HOURS_MODES} onChange={(mode) => onChange({ ...spec, mode })} />
        </>
      );
    case "chase":
      return (
        <>
          <span>5분 사이</span>
          <NumberField label="오른 폭" value={spec.percent} range={RULE_NUMBER_RANGE.chase} onChange={(percent) => onChange({ ...spec, percent })} />
          <span>% 넘게 오르면 사지 않기</span>
        </>
      );
    case "cool":
      return (
        <>
          <span>잃으면</span>
          <NumberField label="쉬는 시간(분)" value={spec.minutes} range={RULE_NUMBER_RANGE.cool} onChange={(minutes) => onChange({ ...spec, minutes })} />
          <span>분 동안 사지 않기</span>
        </>
      );
    case "tags":
      return (
        <>
          <PickSeveral label="태그 고르기" picked={spec.tags} options={[...new Set([...choices.tags, ...spec.tags])].map((tag) => ({ value: tag, label: `#${tagName(tag)}` }))} onChange={(tags) => onChange({ ...spec, tags })} />
          <span>사지 않기</span>
        </>
      );
    case "symbols":
      return (
        <>
          <PickSeveral label="종목 고르기" picked={spec.codes} options={choices.symbols.map(([code, name]) => ({ value: code, label: name }))} onChange={(codes) => onChange({ ...spec, codes })} />
          <span>사지 않기</span>
        </>
      );
    case "pattern":
      return <span>{patternLabel(spec.key)} 자리에서 사지 않기</span>;
    case "add":
      return (
        <>
          <Choice label="더 사지 않을 때" value={spec.when} options={ADD_WHENS} onChange={(when) => onChange({ ...spec, when })} />
          <span>더 사지 않기</span>
        </>
      );
    case "daily_count":
      return (
        <>
          <span>하루에</span>
          <NumberField label="횟수" value={spec.count} range={RULE_NUMBER_RANGE.daily_count} onChange={(count) => onChange({ ...spec, count })} />
          <span>번까지만 사기</span>
        </>
      );
    case "daily_loss":
      return (
        <>
          <span>하루에</span>
          <NumberField label="잃은 돈(만원)" value={spec.manwon} range={RULE_NUMBER_RANGE.daily_loss} onChange={(manwon) => onChange({ ...spec, manwon })} />
          <span>만원 잃으면 그만 사기</span>
        </>
      );
    case "stop":
    case "take":
      return (
        <>
          <span>산 값보다</span>
          <NumberField label={spec.kind === "stop" ? "내린 폭" : "오른 폭"} value={spec.percent} range={RULE_NUMBER_RANGE[spec.kind]} onChange={(percent) => onChange({ ...spec, percent })} />
          <span>% {spec.kind === "stop" ? "내리면" : "오르면"} 팔기</span>
        </>
      );
    case "hold":
      return (
        <>
          <span>산 지</span>
          <NumberField label="분" value={spec.minutes} range={RULE_NUMBER_RANGE.hold} onChange={(minutes) => onChange({ ...spec, minutes })} />
          <span>분이 지나면 팔기</span>
        </>
      );
  }
}
