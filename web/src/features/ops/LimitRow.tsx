import { type FormEvent, Fragment, useEffect, useId, useRef, useState } from "react";
import type { OpsServiceSettings } from "../../api/generated/contract/OpsServiceSettings";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import { HelpTip } from "../ui/HelpTip";
import { editedLimits, limitBlocked, limitChange, limitFormat, limitInputText, limitName, limitUseText, limitValueText, limitView, type LimitDrafts, type LimitId } from "./limits";
import { saveFailureText, type ServiceSave } from "./serviceSave";
import { SETTING_HELP } from "./settingHelp";
import { UNKNOWN_LABEL } from "./statusModel";

export function Meter({ ratio, hot }: { readonly ratio: number; readonly hot: boolean }) {
  return (
    <span aria-hidden="true" className="ops-meter" data-hot={hot ? "" : undefined}>
      <i style={{ width: `${Math.max(1, Math.min(100, ratio * 100))}%` }} />
    </span>
  );
}

interface Editing {
  readonly members: readonly LimitId[];
  readonly drafts: LimitDrafts;
}

interface Props {
  readonly id: LimitId;
  readonly settings: OpsServiceSettings;
  readonly status: OpsStatus | null;
  readonly save: ServiceSave;
}

export function LimitRow({ id, settings, status, save }: Props) {
  const inputPrefix = useId();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [rejected, setRejected] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const returnsFocus = useRef(false);
  useEffect(() => {
    if (editing !== null || !returnsFocus.current || save.isPending) return;
    returnsFocus.current = false;
    opener.current?.focus();
  }, [editing, save.isPending]);
  const name = limitName(id);
  const { value, use, ratio, hot } = limitView(id, settings, status);
  const valueText = value === null ? UNKNOWN_LABEL : limitValueText(id, value);
  const locked = save.isPending || limitBlocked(id, settings) !== null;

  const open = () => {
    if (locked) return;
    setRejected(null);
    setFailure(null);
    const members = editedLimits(id, settings, status);
    setEditing({ members, drafts: Object.fromEntries(members.map((member) => [member, limitInputText(member, settings, status)])) });
  };
  const close = () => {
    returnsFocus.current = true;
    setEditing(null);
    setRejected(null);
  };
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const change = limitChange(id, editing?.drafts ?? {}, settings, status);
    if (change.kind === "invalid") {
      setRejected(change.message);
      return;
    }
    setRejected(null);
    save.mutate(change.value, { onError: (error) => setFailure(saveFailureText(error)), onSettled: close });
  };

  if (editing !== null) {
    return (
      <form
        className="ops-edit"
        data-help-row
        aria-label={`${name} 상한`}
        noValidate
        onSubmit={submit}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || save.isPending) return;
          event.preventDefault();
          event.stopPropagation();
          close();
        }}
      >
        {editing.members.map((member) => (
          <Fragment key={member}>
            <div className="ops-edit-label">
              <label htmlFor={`${inputPrefix}-${member}`}>{`${limitName(member)} 상한${limitFormat(member) === "dollar" ? "(달러)" : ""}`}</label>
              <HelpTip name={limitName(member)} help={SETTING_HELP[member]} />
            </div>
            <input
              id={`${inputPrefix}-${member}`}
              className="ui-field num"
              inputMode={limitFormat(member) === "dollar" ? "decimal" : "numeric"}
              autoComplete="off"
              autoFocus={member === id}
              disabled={save.isPending}
              value={editing.drafts[member] ?? ""}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => {
                const text = event.target.value;
                setEditing((current) => current && { ...current, drafts: { ...current.drafts, [member]: text } });
                setRejected(null);
              }}
            />
          </Fragment>
        ))}
        <button type="submit" className="btn btn-primary btn-lg" disabled={save.isPending}>저장</button>
        <button type="button" className="btn-ghost btn-lg" disabled={save.isPending} onClick={close}>취소</button>
        {rejected !== null ? (
          <p role="alert" className="ops-error">{rejected}</p>
        ) : (
          SETTING_HELP[id].note !== undefined && <p className="ops-note">{SETTING_HELP[id].note}</p>
        )}
      </form>
    );
  }

  return (
    <div className="ops-limit">
      <div
        className="ops-lim"
        data-help-row
        data-hot={hot ? "" : undefined}
        data-locked={locked ? "" : undefined}
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest("button") === null) open();
        }}
      >
        <div className="ops-lim-line">
          <span className="ops-lim-name">
            {name}
            <HelpTip name={name} help={SETTING_HELP[id]} />
          </span>
          <span className="ops-lim-values num">
            {use !== undefined && (
              <>
                <b>{use === null ? UNKNOWN_LABEL : limitUseText(id, use)}</b> /{" "}
              </>
            )}
            <button ref={opener} type="button" className="ops-lim-value" aria-label={`${name} 상한 ${valueText}, 바꾸기`} disabled={locked} onClick={open}>
              {valueText}
            </button>
          </span>
        </div>
        {ratio !== null && <Meter ratio={ratio} hot={hot} />}
      </div>
      {failure !== null && <p role="alert" className="ops-error">{failure}</p>}
    </div>
  );
}
