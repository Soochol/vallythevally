import { type FormEvent, useState } from "react";
import type { OpsServiceSettings } from "../../api/generated/contract/OpsServiceSettings";
import type { OpsServiceChange } from "../../api/ops";
import { Field } from "../ui/Field";
import { ASSIST_CALL_LABELS, FEED_LIMIT_LABELS, MAIL_LIMIT_LABELS, type Parsed, parseAssistCalls, parseFeedLimits, parseMailLimit } from "./usageLimitsModel";

type Draft<K extends string> = Readonly<Partial<Record<K, string>>>;
const NO_DRAFT: Draft<never> = {};

interface LimitField<K extends string> {
  readonly key: K;
  readonly label: string;
  readonly max: number;
  readonly saved: number | undefined;
}

interface LimitFormProps<K extends string> {
  readonly name: string;
  readonly fields: readonly LimitField<K>[];
  readonly pending: boolean;
  readonly blocked?: string | null;
  readonly note?: string | null;
  readonly parse: (read: (key: K) => string) => Parsed<OpsServiceChange>;
  readonly onSave: (change: OpsServiceChange, settled: () => void) => void;
}

function LimitForm<K extends string>({ name, fields, pending, blocked = null, note = null, parse, onSave }: LimitFormProps<K>) {
  const [draft, setDraft] = useState<Draft<K>>(NO_DRAFT);
  const [error, setError] = useState<string | null>(null);
  const read = (key: K): string => draft[key] ?? String(fields.find((field) => field.key === key)?.saved ?? "");
  const disabled = pending || blocked !== null;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsed = parse(read);
    if (parsed.kind === "invalid") {
      setError(parsed.message);
      return;
    }
    setError(null);
    onSave(parsed.value, () => setDraft(NO_DRAFT));
  };

  return (
    <form className="ops-control-limits" aria-label={name} noValidate onSubmit={submit}>
      {fields.map((field) => (
        <div key={field.key} className="ops-control ops-control-cap ops-control-limit">
          <Field
            label={field.label}
            layout="inline"
            type="number"
            inputMode="numeric"
            min={1}
            max={field.max}
            step={1}
            className="num"
            value={read(field.key)}
            disabled={disabled}
            onChange={(event) => {
              const text = event.target.value;
              setDraft((current) => ({ ...current, [field.key]: text }));
              setError(null);
            }}
          />
        </div>
      ))}
      <div className="ops-control ops-control-submit">
        <span className="ops-control-label" aria-hidden="true" />
        <button type="submit" className="btn" disabled={disabled}>저장</button>
        {(blocked ?? note) !== null && <p className="ops-control-note">{blocked ?? note}</p>}
      </div>
      {error !== null && <p role="alert" className="ops-control-error">{error}</p>}
    </form>
  );
}

interface UsageLimitsProps {
  readonly settings: OpsServiceSettings;
  readonly pending: boolean;
  readonly onSave: (change: OpsServiceChange, settled: () => void) => void;
}

const changeOf = <T,>(parsed: Parsed<T>, change: (value: T) => OpsServiceChange): Parsed<OpsServiceChange> =>
  parsed.kind === "invalid" ? parsed : { kind: "ok", value: change(parsed.value) };

export function FeedLimitsForm({ settings, pending, onSave }: UsageLimitsProps) {
  const { feedLimits, usageCeilings } = settings;
  const field = (key: keyof typeof FEED_LIMIT_LABELS) => ({ key, label: FEED_LIMIT_LABELS[key], max: usageCeilings[key], saved: feedLimits?.[key] });
  return (
    <LimitForm
      name="실시간 허브 한도"
      fields={[field("visitorSymbols"), field("visitorConnectionsPerAddress"), field("connectionsPerAccount")]}
      pending={pending}
      note={feedLimits === null ? "지금 값을 알 수 없습니다. 실시간 허브가 응답하면 보입니다" : null}
      parse={(read) => changeOf(parseFeedLimits(read, usageCeilings), (limits) => ({ kind: "feed_limits", limits }))}
      onSave={onSave}
    />
  );
}

export function AssistCallsForm({ settings, pending, onSave }: UsageLimitsProps) {
  const { assist, assistCalls, usageCeilings } = settings;
  return (
    <LimitForm
      name="AI 사용 횟수"
      fields={[
        { key: "dayCalls", label: ASSIST_CALL_LABELS.dayCalls, max: usageCeilings.assistDayCalls, saved: assistCalls.dayCalls },
        { key: "monthCalls", label: ASSIST_CALL_LABELS.monthCalls, max: usageCeilings.assistMonthCalls, saved: assistCalls.monthCalls },
      ]}
      pending={pending}
      blocked={assist.keyConfigured ? null : "AI 공급자 키가 없어 바꿀 수 없습니다"}
      parse={(read) => changeOf(parseAssistCalls(read, usageCeilings), (calls) => ({ kind: "assist_calls", calls }))}
      onSave={onSave}
    />
  );
}

export function MailLimitForm({ settings, pending, onSave }: UsageLimitsProps) {
  const { mail, usageCeilings } = settings;
  return (
    <LimitForm
      name="로그인 메일"
      fields={[{ key: "dailyLimit", label: MAIL_LIMIT_LABELS.dailyLimit, max: usageCeilings.mailDaily, saved: mail.dailyLimit }]}
      pending={pending}
      blocked={mail.serverConfigured ? null : "메일 서버가 없어 바꿀 수 없습니다"}
      note="지난 24시간 동안 보낸 수로 셉니다"
      parse={(read) => changeOf(parseMailLimit(read, usageCeilings), (limit) => ({ kind: "mail_limit", limit }))}
      onSave={onSave}
    />
  );
}
