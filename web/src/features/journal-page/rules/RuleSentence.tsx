import { useEffect, useState } from "react";
import { Select } from "../../menu/Select";
import { formatMinutes } from "../journalEngine";
import { numberInRange, RULE_NUMBER_RANGE, RULE_TIME_CHOICES, type NumberRange, type RuleSpec } from "./ruleModel";
import { patternLabel, slotLabel } from "./ruleText";

export interface RuleChoices {
  readonly tags: readonly string[];
  readonly symbols: readonly (readonly [string, string])[];
}

function NumberField({ label, value, range, onChange }: { label: string; value: number; range: NumberRange; onChange(value: number): void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const invalid = !numberInRange(draft.trim() === "" ? Number.NaN : Number(draft), range);
  return (
    <>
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
    </>
  );
}

function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: readonly { value: T; label: string }[]; onChange(value: T): void }) {
  return <Select label={label} value={value} options={options} onChange={onChange} className="jrn-rule-choice" />;
}

const withCurrent = <T,>(values: readonly T[], current: T): readonly T[] => (values.includes(current) ? values : [current, ...values]);

export function RuleSentence({ spec, choices, onChange }: { spec: RuleSpec; choices: RuleChoices; onChange(spec: RuleSpec): void }) {
  switch (spec.kind) {
    case "time":
      return (
        <>
          <Choice label="시각" value={spec.minute} options={withCurrent(RULE_TIME_CHOICES, spec.minute).map((minute) => ({ value: minute, label: formatMinutes(minute) }))} onChange={(minute) => onChange({ ...spec, minute })} />
          <Choice label="앞뒤" value={spec.side} options={[{ value: "after", label: "뒤" }, { value: "before", label: "전" }]} onChange={(side) => onChange({ ...spec, side })} />
          <span>에는 사지 않기</span>
        </>
      );
    case "tag":
      return (
        <>
          <Choice label="태그" value={spec.tag} options={withCurrent(choices.tags, spec.tag).map((tag) => ({ value: tag, label: `#${tag}` }))} onChange={(tag) => onChange({ ...spec, tag })} />
          <span>매매 하지 않기</span>
        </>
      );
    case "symbol": {
      const known = choices.symbols.some(([code]) => code === spec.code);
      const symbols = known ? choices.symbols : [[spec.code, spec.code] as const, ...choices.symbols];
      return (
        <>
          <Choice label="종목" value={spec.code} options={symbols.map(([code, name]) => ({ value: code, label: name }))} onChange={(code) => onChange({ ...spec, code })} />
          <span>사지 않기</span>
        </>
      );
    }
    case "slot":
      return <span>{slotLabel(spec.slot)}에는 사지 않기</span>;
    case "pattern":
      return <span>{patternLabel(spec.key)} 자리에서 사지 않기</span>;
    case "no_add_down":
      return <span>내릴 때 더 사지 않기</span>;
    case "no_add_up":
      return <span>오를 때 더 사지 않기</span>;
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
          <span>만원 잃으면 그날은 그만 사기</span>
        </>
      );
  }
}
