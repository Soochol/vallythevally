import { type FormEvent, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Navigate } from "react-router";
import { ApiRequestError } from "../../api/http";
import type { OpsServiceSettings } from "../../api/generated/contract/OpsServiceSettings";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import {
  opsServiceSettingsQuery,
  opsStatusQuery,
  type OpsServiceChange,
  type OpsServiceSettingsResult,
  saveOpsServiceChange,
  useOpsServiceSettings,
} from "../../api/ops";
import { Section } from "../collector-board/parts";
import { ErrorState, Skeleton } from "../overlay/State";
import { Field } from "../ui/Field";
import { Segmented } from "../ui/Segmented";
import { formatCell, formatCount, UNKNOWN_LABEL } from "./statusModel";

const ACCESS_OPTIONS = [
  { value: "closed", label: "닫힘" },
  { value: "charts", label: "차트만" },
  { value: "realtime", label: "차트와 실시간" },
] as const;

const GATE_OPTIONS = [
  { value: "open", label: "열림" },
  { value: "paused", label: "멈춤" },
] as const;

const MAX_ACCOUNTS_CEILING = 4_294_967_295;

function parseMaxAccounts(text: string): number | null {
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return value <= MAX_ACCOUNTS_CEILING ? value : null;
}

function Controls({ settings, visitors }: { readonly settings: OpsServiceSettings; readonly visitors: OpsStatus["visitors"] }) {
  const queryClient = useQueryClient();
  const settingsKey = opsServiceSettingsQuery(false).queryKey;
  const [draft, setDraft] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | undefined>(undefined);
  const save = useMutation({
    scope: { id: "ops-service-settings" },
    mutationFn: saveOpsServiceChange,
    onMutate: () => queryClient.cancelQueries({ queryKey: settingsKey }),
    onSuccess: async (saved) => {
      await queryClient.cancelQueries({ queryKey: settingsKey });
      const next: OpsServiceSettingsResult = { kind: "ok", settings: saved };
      queryClient.setQueryData(settingsKey, next);
      void queryClient.invalidateQueries({ queryKey: opsStatusQuery(false).queryKey });
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: settingsKey }),
    onSettled: (_saved, _error, change) => {
      if (change.kind === "max_accounts") setDraft(null);
    },
  });
  const pending: OpsServiceChange | null = save.isPending ? save.variables : null;
  const access = pending?.kind === "visitor_access" ? pending.visitorAccess : settings.visitorAccess;
  const gate = pending?.kind === "signup_gate" ? pending.gate : settings.signup.gate;
  const maxAccounts = draft ?? String(settings.signup.maxAccounts);

  const saveMaxAccounts = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = parseMaxAccounts(maxAccounts);
    if (value === null) {
      setDraftError(`0부터 ${formatCount(MAX_ACCOUNTS_CEILING)}까지의 정수를 입력하세요`);
      return;
    }
    setDraftError(undefined);
    save.mutate({ kind: "max_accounts", maxAccounts: value });
  };

  return (
    <>
      <div className="ops-control">
        <span className="ops-control-label">방문자 공개 범위</span>
        <Segmented
          label="방문자 공개 범위"
          options={ACCESS_OPTIONS}
          value={access}
          disabled={save.isPending}
          onChange={(next) => {
            if (next !== access) save.mutate({ kind: "visitor_access", visitorAccess: next });
          }}
        />
        <p className="ops-control-note">
          방문자 실시간 연결{" "}
          <span className="num" data-unknown={visitors.state === "unknown" ? "" : undefined}>
            {visitors.state === "unknown" ? UNKNOWN_LABEL : formatCell(visitors, (value) => `${formatCount(value.connections)} / ${formatCount(value.limit)}`)}
          </span>
        </p>
      </div>
      <div className="ops-control">
        <span className="ops-control-label">가입</span>
        <Segmented
          label="가입"
          options={GATE_OPTIONS}
          value={gate}
          disabled={save.isPending}
          onChange={(next) => {
            if (next !== gate) save.mutate({ kind: "signup_gate", gate: next });
          }}
        />
      </div>
      <form className="ops-control ops-control-cap" noValidate onSubmit={saveMaxAccounts}>
        <Field
          label="가입 상한"
          layout="inline"
          type="number"
          inputMode="numeric"
          min={0}
          max={MAX_ACCOUNTS_CEILING}
          step={1}
          className="num"
          error={draftError}
          value={maxAccounts}
          disabled={save.isPending}
          onChange={(event) => {
            setDraft(event.target.value);
            setDraftError(undefined);
          }}
        />
        <button type="submit" className="btn" disabled={save.isPending}>저장</button>
      </form>
      {save.isError && (
        <p role="alert" className="ops-control-error">
          저장하지 못했습니다. {save.error instanceof ApiRequestError ? save.error.message : "잠시 뒤 다시 시도해 주세요"}
        </p>
      )}
    </>
  );
}

export function ServiceControls({ visitors }: { readonly visitors: OpsStatus["visitors"] }) {
  const query = useOpsServiceSettings();
  if (query.data?.kind === "denied") return <Navigate to="/" replace />;
  return (
    <Section id="ops-service-controls" title="공개와 가입">
      {query.data !== undefined ? (
        <Controls settings={query.data.settings} visitors={visitors} />
      ) : query.isError ? (
        <ErrorState message="공개와 가입 설정을 불러오지 못했습니다" retry={() => void query.refetch()} />
      ) : (
        <Skeleton label="공개와 가입 설정을 불러오는 중" />
      )}
    </Section>
  );
}
