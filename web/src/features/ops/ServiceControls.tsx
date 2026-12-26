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
import { formatConnectionUse, formatCount, parseRealtimeLimits, realtimeLimitsPending, realtimeLimitsRangeText } from "./statusModel";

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

type ConnectionUse = Pick<OpsStatus, "connections" | "visitors">;

interface LimitsDraft {
  readonly connections?: string;
  readonly visitors?: string;
}

function UseNote({ label, cell }: { readonly label: string; readonly cell: ConnectionUse["connections"] }) {
  return (
    <p className="ops-control-note">
      {label}{" "}
      <span className="num" data-unknown={cell.state === "unknown" ? "" : undefined}>{formatConnectionUse(cell)}</span>
    </p>
  );
}

function Controls({ settings, use }: { readonly settings: OpsServiceSettings; readonly use: ConnectionUse }) {
  const queryClient = useQueryClient();
  const settingsKey = opsServiceSettingsQuery(false).queryKey;
  const [draft, setDraft] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | undefined>(undefined);
  const [limitsDraft, setLimitsDraft] = useState<LimitsDraft>({});
  const [limitsError, setLimitsError] = useState<string | undefined>(undefined);
  const save = useMutation({
    scope: { id: "ops-service-settings" },
    mutationFn: saveOpsServiceChange,
    onMutate: () => queryClient.cancelQueries({ queryKey: settingsKey }),
    onSuccess: async (saved, change) => {
      await queryClient.cancelQueries({ queryKey: settingsKey });
      const next: OpsServiceSettingsResult = { kind: "ok", settings: saved };
      queryClient.setQueryData(settingsKey, next);
      const refreshed = queryClient.invalidateQueries({ queryKey: opsStatusQuery(false).queryKey });
      if (change.kind === "realtime_limits") await refreshed;
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: settingsKey }),
    onSettled: (_saved, _error, change) => {
      if (change.kind === "max_accounts") setDraft(null);
      if (change.kind === "realtime_limits") setLimitsDraft({});
    },
  });
  const pending: OpsServiceChange | null = save.isPending ? save.variables : null;
  const access = pending?.kind === "visitor_access" ? pending.visitorAccess : settings.visitorAccess;
  const gate = pending?.kind === "signup_gate" ? pending.gate : settings.signup.gate;
  const maxAccounts = draft ?? String(settings.signup.maxAccounts);
  const ceiling = settings.realtimeConnectionsCeiling;
  const maxConnections = limitsDraft.connections ?? String(settings.realtimeLimits?.maxConnections ?? (use.connections.state === "known" ? use.connections.value.limit : ""));
  const maxVisitors = limitsDraft.visitors ?? String(settings.realtimeLimits?.maxVisitorConnections ?? (use.visitors.state === "known" ? use.visitors.value.limit : ""));
  const unapplied = pending?.kind !== "realtime_limits" && realtimeLimitsPending(settings.realtimeLimits, use);

  const editLimits = (patch: LimitsDraft) => {
    setLimitsDraft((current) => ({ ...current, ...patch }));
    setLimitsError(undefined);
  };

  const saveLimits = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const limits = parseRealtimeLimits(maxConnections, maxVisitors, ceiling);
    if (limits === null) {
      setLimitsError(realtimeLimitsRangeText(ceiling));
      return;
    }
    setLimitsError(undefined);
    save.mutate({ kind: "realtime_limits", limits });
  };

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
      <form className="ops-control ops-control-cap" aria-label="가입 상한" noValidate onSubmit={saveMaxAccounts}>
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
      <form className="ops-control-limits" aria-label="실시간 연결" noValidate onSubmit={saveLimits}>
        <div className="ops-control ops-control-cap ops-control-limit">
          <Field
            label="실시간 연결 상한"
            layout="inline"
            type="number"
            inputMode="numeric"
            min={2}
            max={ceiling}
            step={1}
            className="num"
            value={maxConnections}
            disabled={save.isPending}
            onChange={(event) => editLimits({ connections: event.target.value })}
          />
          <UseNote label="실시간 연결" cell={use.connections} />
        </div>
        <div className="ops-control ops-control-cap ops-control-limit">
          <Field
            label="방문자 몫"
            layout="inline"
            type="number"
            inputMode="numeric"
            min={1}
            max={ceiling - 1}
            step={1}
            className="num"
            value={maxVisitors}
            disabled={save.isPending}
            onChange={(event) => editLimits({ visitors: event.target.value })}
          />
          <UseNote label="방문자 실시간 연결" cell={use.visitors} />
        </div>
        <div className="ops-control ops-control-submit">
          <span className="ops-control-label" aria-hidden="true" />
          <button type="submit" className="btn" disabled={save.isPending}>저장</button>
          {unapplied && <p role="status" className="ops-control-note">아직 적용되지 않았습니다. 1분 안에 다시 적용합니다</p>}
        </div>
        {limitsError !== undefined && <p role="alert" className="ops-control-error">{limitsError}</p>}
      </form>
      {save.isError && (
        <p role="alert" className="ops-control-error">
          저장하지 못했습니다. {save.error instanceof ApiRequestError ? save.error.message : "잠시 뒤 다시 시도해 주세요"}
        </p>
      )}
    </>
  );
}

export function ServiceControls({ use }: { readonly use: ConnectionUse }) {
  const query = useOpsServiceSettings();
  if (query.data?.kind === "denied") return <Navigate to="/" replace />;
  return (
    <Section id="ops-service-controls" title="서비스 설정">
      {query.data !== undefined ? (
        <Controls settings={query.data.settings} use={use} />
      ) : query.isError ? (
        <ErrorState message="서비스 설정을 불러오지 못했습니다" retry={() => void query.refetch()} />
      ) : (
        <Skeleton label="서비스 설정을 불러오는 중" />
      )}
    </Section>
  );
}
