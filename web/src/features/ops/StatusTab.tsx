import type { ReactNode } from "react";
import type { OpsServiceSettings } from "../../api/generated/contract/OpsServiceSettings";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import type { OpsServiceChange, useOpsServiceSettings, useOpsStatus } from "../../api/ops";
import { Cell, Empty, Status, Table } from "../collector-board/parts";
import { ErrorState, Skeleton } from "../overlay/State";
import { Notice } from "../ui/Notice";
import { freshnessRows } from "./freshness";
import { LimitRow } from "./LimitRow";
import { limitBlocked, type LimitId } from "./limits";
import { saveFailureText, type ServiceSave, useServiceSave } from "./serviceSave";
import { SettingSwitch } from "./SettingSwitch";
import { SETTING_HELP } from "./settingHelp";
import {
  AGE_WARN_SECS,
  ageDisplay,
  formatCell,
  formatCount,
  formatFramesPerBatch,
  formatUsdMicros,
  readClassLabel,
  realtimeLimitsNote,
  sameDayTimeText,
  UNKNOWN_LABEL,
} from "./statusModel";
import { modelName, storyRowsToday, storySpendingText, storyUsd } from "./storyUse";
import { ACCESS_OPTIONS, GATE_OPTIONS, statusTopics, type StatusTopicId } from "./statusTopics";
import { TopicSplit } from "./TopicSplit";
import { TrafficSection } from "./TrafficChart";

const ASSIST_OPTIONS = [
  { value: "on", label: "켜짐" },
  { value: "off", label: "꺼짐" },
] as const;

type SettingsQuery = ReturnType<typeof useOpsServiceSettings>;

function PaneTitle({ children }: { readonly children: ReactNode }) {
  return <h2 className="page-part-title ops-pane-title">{children}</h2>;
}

function Fact({ label, warn = false, children }: { readonly label: string; readonly warn?: boolean; readonly children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={warn ? "num text-warning" : "num"} data-warn={warn ? "true" : "false"}>{children}</dd>
    </div>
  );
}

function Freshness({ status }: { readonly status: OpsStatus | null }) {
  return (
    <>
      <PaneTitle>자료 시각</PaneTitle>
      {status === null ? (
        <Empty>{UNKNOWN_LABEL}</Empty>
      ) : (
        <ul aria-label="자료 시각" className="ops-fresh">
          {freshnessRows(status).map((row) => (
            <li key={row.id} data-late={row.late ? "" : undefined} data-unknown={row.ratio === null ? "" : undefined} title={row.asOf === null ? undefined : `기준 ${sameDayTimeText(row.asOf, status.generatedAt)}`}>
              <span>{row.label}</span>
              <span aria-hidden="true" className="ops-fresh-track">
                {row.ratio !== null && <i style={{ width: `${Math.min(100, row.ratio * 50)}%` }} />}
              </span>
              <span className="num">
                {row.ageText}
                {row.late && <span className="sr-only"> 늦음</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Hub({ hub }: { readonly hub: OpsStatus["hub"] | null }) {
  if (hub === null || hub.state === "unknown") return <Empty>{UNKNOWN_LABEL}</Empty>;
  const { connections, batches, framesSent, framesDropped, tap, whaleSource } = hub.value;
  return (
    <dl className="ops-facts">
      <Fact label="연결">{formatCount(connections)}</Fact>
      <Fact label="수신 종목">{formatCount(tap.collectedSymbols)}</Fact>
      <Fact label="끊긴 스트림" warn={tap.interruptedStreams > 0}>{formatCount(tap.interruptedStreams)}</Fact>
      <Fact label="건너뛴 프레임" warn={framesDropped > 0}>{formatCount(framesDropped)}</Fact>
      <Fact label="전송 묶음">{formatCount(batches)}</Fact>
      <Fact label="전송 프레임">{formatCount(framesSent)}</Fact>
      <Fact label="묶음당 프레임">{formatFramesPerBatch(framesSent, batches)}</Fact>
      <Fact label="수신 계획 적재" warn={!tap.planLoaded}>
        <Status tone={tap.planLoaded ? "ok" : "warn"}>{tap.planLoaded ? "적재됨" : "미적재"}</Status>
      </Fact>
      <Fact label="고래 원천">
        <Status tone={whaleSource ? "ok" : "idle"}>{whaleSource ? "켜짐" : "꺼짐"}</Status>
      </Fact>
    </dl>
  );
}

function ScreenerFacts({ copy, generatedAt }: { readonly copy: OpsStatus["screenerCopy"]; readonly generatedAt: number }) {
  if (copy.state === "unknown") return <Fact label="조건검색 사본">{UNKNOWN_LABEL}</Fact>;
  const { enabled, generation, modifiedAt } = copy.value;
  const age = ageDisplay(generatedAt, modifiedAt, AGE_WARN_SECS.screenerCopy);
  return (
    <>
      <Fact label="조건검색 사본 사용">{enabled ? "켜짐" : "꺼짐"}</Fact>
      <Fact label="조건검색 사본 세대">{generation === null ? UNKNOWN_LABEL : formatCount(generation)}</Fact>
      <Fact label="조건검색 사본 수정" warn={age.warn}>
        {modifiedAt === null ? UNKNOWN_LABEL : `${sameDayTimeText(modifiedAt, generatedAt)} · ${age.text}`}
      </Fact>
    </>
  );
}

function Reads({ status }: { readonly status: OpsStatus | null }) {
  if (status === null) return <Empty>{UNKNOWN_LABEL}</Empty>;
  const { reads, screenerCopy, generatedAt } = status;
  return (
    <>
      {reads.rejections.length === 0 && <Empty>기록된 거절이 없습니다.</Empty>}
      <dl className="ops-facts">
        {reads.rejections.map((entry) => (
          <Fact key={entry.class} label={`${readClassLabel(entry.class)} 거절`}>{`${formatCount(entry.count)}건`}</Fact>
        ))}
        <Fact label="조회 차선">{formatCell(reads.queryLanes, (value) => `열림 ${formatCount(value.open)} · 쉼 ${formatCount(value.cooling)}`)}</Fact>
        <Fact label="백테스트">{formatCell(reads.backtest, (value) => `실행 ${formatCount(value.running)} · 대기 ${formatCount(value.waiting)}`)}</Fact>
        <ScreenerFacts copy={screenerCopy} generatedAt={generatedAt} />
      </dl>
    </>
  );
}

function AssistUse({ assist }: { readonly assist: OpsStatus["assist"] | null }) {
  if (assist === null) return <Empty>{UNKNOWN_LABEL}</Empty>;
  const rows = [
    ["호출", (value: { calls: number }) => formatCount(value.calls)],
    ["비용", (value: { costMicros: number }) => formatUsdMicros(value.costMicros)],
    ["예약 비용", (value: { heldMicros: number }) => formatUsdMicros(value.heldMicros)],
  ] as const;
  return (
    <Table label="AI 보조" head={["항목", "오늘", "이번 달"]}>
      {rows.map(([label, format]) => (
        <tr key={label}>
          <Cell first>{label}</Cell>
          <Cell><span className="num">{formatCell(assist.today, format)}</span></Cell>
          <Cell><span className="num">{formatCell(assist.month, format)}</span></Cell>
        </tr>
      ))}
    </Table>
  );
}

function StoryUse({ status }: { readonly status: OpsStatus | null }) {
  if (status === null || status.storyUse.state === "unknown") return <Empty>{UNKNOWN_LABEL}</Empty>;
  const { storyUse, generatedAt } = status;
  if (storyUse.value.length === 0) return <Empty>최근 30일 동안 쓴 기록이 없습니다.</Empty>;
  return (
    <>
      <dl className="ops-facts">
        <Fact label="오늘">{storySpendingText(storyUse, (rows) => storyRowsToday(rows, generatedAt))}</Fact>
        <Fact label="최근 30일">{storySpendingText(storyUse)}</Fact>
      </dl>
      <Table label="종목 이야기 사용량" head={["날짜", "한 일", "모델", "호출", "입력 토큰", "출력 토큰", "비용"]}>
        {storyUse.value.map((row) => (
          <tr key={`${row.date}:${row.task}:${row.model}`}>
            <Cell first><span className="num">{row.date}</span></Cell>
            <Cell>{row.task}</Cell>
            <Cell>{modelName(row.model)}</Cell>
            <Cell><span className="num">{formatCount(row.calls)}</span></Cell>
            <Cell><span className="num">{formatCount(row.inputTokens)}</span></Cell>
            <Cell><span className="num">{formatCount(row.outputTokens)}</span></Cell>
            <Cell><span className="num">{storyUsd(row.costMicros)}</span></Cell>
          </tr>
        ))}
      </Table>
    </>
  );
}

function Refusals({ status }: { readonly status: OpsStatus | null }) {
  const rejected = (cell: OpsStatus["connections"] | undefined) => (cell?.state === "known" ? `${formatCount(cell.value.rejected)}건` : UNKNOWN_LABEL);
  return (
    <dl className="ops-facts">
      <Fact label="실시간 연결 거절">{rejected(status?.connections)}</Fact>
      <Fact label="방문자 연결 거절">{rejected(status?.visitors)}</Fact>
    </dl>
  );
}

interface SettingsProps {
  readonly query: SettingsQuery;
  readonly title?: boolean;
  readonly children: (settings: OpsServiceSettings) => ReactNode;
}

function Settings({ query, title = false, children }: SettingsProps) {
  return (
    <section aria-label="서비스 설정" className="ops-settings">
      {title && <h3 className="ops-subtitle">설정</h3>}
      {query.data?.kind === "ok" ? (
        children(query.data.settings)
      ) : query.isError ? (
        <ErrorState message="서비스 설정을 불러오지 못했습니다" retry={() => void query.refetch()} />
      ) : (
        <Skeleton label="서비스 설정을 불러오는 중" />
      )}
    </section>
  );
}

const switchFailure = (save: ServiceSave, kind: OpsServiceChange["kind"]): string | null =>
  save.isError && save.variables.limit === undefined && save.variables.change.kind === kind ? saveFailureText(save.error) : null;

interface PaneProps {
  readonly id: StatusTopicId;
  readonly status: OpsStatus | null;
  readonly query: SettingsQuery;
  readonly save: ServiceSave;
}

function Pane({ id, status, query, save }: PaneProps) {
  const pending = save.isPending ? save.variables.change : null;
  const rows = (settings: OpsServiceSettings, ids: readonly LimitId[]) => ids.map((limit) => <LimitRow key={limit} id={limit} settings={settings} status={status} save={save} />);
  const blockedNote = (settings: OpsServiceSettings, limit: LimitId) => {
    const reason = limitBlocked(limit, settings);
    return reason === null ? null : <p className="ops-note">{reason}</p>;
  };
  switch (id) {
    case "fresh":
      return <Freshness status={status} />;
    case "conn":
      return (
        <>
          <TrafficSection />
          <Refusals status={status} />
          <Settings query={query} title>
            {(settings) => {
              const note = pending?.kind === "realtime_limits" || status === null ? null : realtimeLimitsNote(settings.realtimeLimits, status);
              return (
                <>
                  {rows(settings, ["conn", "vis"])}
                  {note !== null && <p role="status" className="ops-note">{note}</p>}
                  {rows(settings, ["sym", "addr", "per"])}
                  {settings.feedLimits === null && <p className="ops-note">지금 값을 알 수 없습니다. 실시간 허브가 응답하면 보입니다</p>}
                </>
              );
            }}
          </Settings>
        </>
      );
    case "acc":
      return (
        <>
          <PaneTitle>공개와 가입</PaneTitle>
          <Settings query={query}>
            {(settings) => {
              const access = pending?.kind === "visitor_access" ? pending.visitorAccess : settings.visitorAccess;
              const gate = pending?.kind === "signup_gate" ? pending.gate : settings.signup.gate;
              return (
                <>
                  <SettingSwitch
                    name="방문자 공개"
                    help={SETTING_HELP.access}
                    options={ACCESS_OPTIONS}
                    value={access}
                    disabled={save.isPending}
                    failure={switchFailure(save, "visitor_access")}
                    onChange={(visitorAccess) => save.mutate({ change: { kind: "visitor_access", visitorAccess } })}
                  />
                  <SettingSwitch
                    name="가입"
                    help={SETTING_HELP.gate}
                    options={GATE_OPTIONS}
                    value={gate}
                    disabled={save.isPending}
                    failure={switchFailure(save, "signup_gate")}
                    onChange={(next) => save.mutate({ change: { kind: "signup_gate", gate: next } })}
                  />
                  {rows(settings, ["acc"])}
                </>
              );
            }}
          </Settings>
        </>
      );
    case "hub":
      return (
        <>
          <PaneTitle>실시간 허브</PaneTitle>
          <Hub hub={status?.hub ?? null} />
        </>
      );
    case "read":
      return (
        <>
          <PaneTitle>읽기</PaneTitle>
          <Reads status={status} />
        </>
      );
    case "ai":
      return (
        <>
          <PaneTitle>AI 보조</PaneTitle>
          <AssistUse assist={status?.assist ?? null} />
          <Settings query={query} title>
            {(settings) => {
              const enabled = pending?.kind === "assist_enabled" ? pending.enabled : settings.assist.enabled;
              return (
                <>
                  <SettingSwitch
                    name="AI 보조"
                    help={SETTING_HELP.ai}
                    options={ASSIST_OPTIONS}
                    value={enabled ? "on" : "off"}
                    disabled={save.isPending || !settings.assist.keyConfigured}
                    note={settings.assist.keyConfigured ? null : "공급자 키가 없어 켤 수 없습니다"}
                    failure={switchFailure(save, "assist_enabled")}
                    onChange={(next) => save.mutate({ change: { kind: "assist_enabled", enabled: next === "on" } })}
                  />
                  {rows(settings, ["cost", "day", "mon"])}
                  {blockedNote(settings, "day")}
                </>
              );
            }}
          </Settings>
        </>
      );
    case "story":
      return (
        <>
          <PaneTitle>종목 이야기</PaneTitle>
          <StoryUse status={status} />
        </>
      );
    case "mail":
      return (
        <>
          <PaneTitle>로그인 메일</PaneTitle>
          <Settings query={query}>
            {(settings) => (
              <>
                {rows(settings, ["mail"])}
                {blockedNote(settings, "mail")}
              </>
            )}
          </Settings>
        </>
      );
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}

interface Props {
  readonly statusQuery: ReturnType<typeof useOpsStatus>;
  readonly settingsQuery: SettingsQuery;
}

export function StatusTab({ statusQuery, settingsQuery }: Props) {
  const save = useServiceSave();
  const status = statusQuery.isError || statusQuery.data?.kind !== "ok" ? null : statusQuery.data.status;
  const settings = settingsQuery.data?.kind === "ok" ? settingsQuery.data.settings : null;
  return (
    <TopicSplit
      topics={statusTopics(status, settings)}
      ready={!statusQuery.isPending && !settingsQuery.isPending}
      notice={statusQuery.isError && <Notice tone="warning" action={{ label: "다시 시도", onClick: () => void statusQuery.refetch() }}>서비스 상태를 불러오지 못했습니다</Notice>}
    >
      {(id) => <Pane id={id} status={status} query={settingsQuery} save={save} />}
    </TopicSplit>
  );
}
