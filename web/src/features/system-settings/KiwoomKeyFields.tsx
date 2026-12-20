import { type Dispatch, type ReactNode, useState } from "react";
import type { Broker } from "../../api/generated/Broker";
import { checkKeyPairShape, KEY_TRIMMED_NOTICE, type KeyShapeIssue } from "../../lib/keyShape";
import { KIWOOM_PORTAL_URL } from "../../lib/kiwoomPortal";
import { ExternalLinkIcon } from "../../ui/icons";
import { Field, type SecretEdit, SecretField } from "../ui/Field";
import { ACCOUNT_NUMBER_HINT, ACCOUNT_SHAPE_HINT, HTS_ID_PLACEHOLDER } from "./kisAccount";
import type { KeyEntry, KeyEntryEvent, KeyFieldErrors, KeyFieldName } from "./kiwoomKeys";

export const PORTAL_URL = KIWOOM_PORTAL_URL;

type SecretName = Exclude<KeyFieldName, "alias">;

export const TRIMMED_HELP = KEY_TRIMMED_NOTICE;

export function useTrimNotice<Name extends SecretName>(dispatch: (event: { type: Name; value: string }) => void) {
  const [trimmed, setTrimmed] = useState<ReadonlySet<Name>>(new Set());
  const change = (field: Name) => (value: string, edit: SecretEdit) => {
    setTrimmed((names) => {
      const next = new Set(names);
      if (edit.trimmed) next.add(field);
      else next.delete(field);
      return next;
    });
    dispatch({ type: field, value });
  };
  return { trimmed, change };
}

export function FormActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-end gap-2">{children}</div>;
}

export function CommandAlert({ error, mapped }: { error: string | null; mapped: boolean }) {
  return error === null ? null : <p role="alert" className={mapped ? "sr-only" : "text-m text-danger"}>{error}</p>;
}

export function KeyPortalNote({ broker = "kiwoom" }: { broker?: Broker }) {
  if (broker === "kis") return <p className="text-s text-text-2">앱키·시크릿은 한국투자증권 Open API에서 받고, 계좌번호는 그 앱키를 신청한 계좌를 넣습니다</p>;
  if (broker === "toss") return <p className="text-s text-text-2">앱키·시크릿은 토스증권 Open API 포털에서 받습니다</p>;
  return (
    <div className="text-s flex flex-wrap items-center justify-between gap-2 text-text-2">
      <p className="min-w-0">앱키는 키움 REST API 포털의 계좌 App Key 관리에서 받습니다</p>
      <a className="btn btn-sm" href={PORTAL_URL} target="_blank" rel="noopener noreferrer">포털 열기 <ExternalLinkIcon size={14} /></a>
    </div>
  );
}

export function ShapeNotice({ issue, onApply }: { issue: KeyShapeIssue | null; onApply?(value: string): void }) {
  if (!issue) return null;
  const { suggestedValue } = issue;
  return (
    <div className="text-s flex flex-wrap items-center gap-2" data-shape-code={issue.code}>
      <span className={issue.severity === "error" ? "text-danger" : "text-warning"}>{issue.message}</span>
      {suggestedValue && onApply && (
        <button type="button" className="btn btn-sm" onClick={() => onApply(suggestedValue)}>
          이름표 떼기
        </button>
      )}
    </div>
  );
}

export function KeyFields({ entry, dispatch, disabled, keyHint, errors = {} }: { entry: KeyEntry; dispatch: Dispatch<KeyEntryEvent>; disabled: boolean; keyHint?: string; errors?: KeyFieldErrors }) {
  const { trimmed, change } = useTrimNotice(dispatch);
  const shape = checkKeyPairShape(entry.appKey, entry.appSecret);
  return (
    <>
      <Field label="별칭" name="kiwoom-key-alias" autoComplete="off" maxLength={20} disabled={disabled} value={entry.alias} error={errors.alias} onChange={(e) => dispatch({ type: "alias", value: e.target.value })} />
      <div className="flex flex-col gap-1">
        <SecretField label="앱키" name="kiwoom-app-key" placeholder={keyHint} disabled={disabled} value={entry.appKey} error={errors.appKey} help={trimmed.has("appKey") ? TRIMMED_HELP : undefined} onChange={change("appKey")} />
        {!errors.appKey && <ShapeNotice issue={shape.appKey} onApply={(value) => dispatch({ type: "appKey", value })} />}
      </div>
      <div className="flex flex-col gap-1">
        <SecretField label="시크릿" name="kiwoom-app-secret" placeholder={keyHint} disabled={disabled} value={entry.appSecret} error={errors.appSecret} help={trimmed.has("appSecret") ? TRIMMED_HELP : undefined} onChange={change("appSecret")} />
        {!errors.appSecret && <ShapeNotice issue={shape.appSecret} onApply={(value) => dispatch({ type: "appSecret", value })} />}
      </div>
    </>
  );
}

export function KisAccountFields({ entry, dispatch, disabled, errors = {} }: { entry: KeyEntry; dispatch: Dispatch<KeyEntryEvent>; disabled: boolean; errors?: KeyFieldErrors }) {
  const { trimmed, change } = useTrimNotice(dispatch);
  return (
    <>
      <SecretField label="계좌번호" name="kis-account-no" maxLength={12} placeholder={ACCOUNT_SHAPE_HINT} disabled={disabled} value={entry.accountNo} error={errors.accountNo} help={trimmed.has("accountNo") ? TRIMMED_HELP : ACCOUNT_NUMBER_HINT} onChange={change("accountNo")} />
      <Field label="HTS ID" name="kis-hts-id" autoComplete="off" spellCheck={false} maxLength={16} placeholder={HTS_ID_PLACEHOLDER} disabled={disabled} value={entry.htsId} onChange={(e) => dispatch({ type: "htsId", value: e.target.value })} />
    </>
  );
}
