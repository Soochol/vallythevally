import type { OpsServiceSettings } from "../../api/generated/contract/OpsServiceSettings";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import type { OpsStoryUse } from "../../api/generated/contract/OpsStoryUse";
import type { SignupGate } from "../../api/generated/contract/SignupGate";
import type { VisitorAccess } from "../../api/generated/contract/VisitorAccess";
import { freshnessRows } from "./freshness";
import { type LimitId, limitUseText, limitValueText, limitView } from "./limits";
import { formatCell, formatCount, sourcePhaseMeta, UNKNOWN_LABEL } from "./statusModel";
import { storyRowsToday, storySpending, storyUsd } from "./storyUse";
import { attentionText, type Topic } from "./topics";

export const ACCESS_OPTIONS = [
  { value: "closed", label: "닫힘" },
  { value: "charts", label: "차트만" },
  { value: "realtime", label: "차트와 실시간" },
] as const satisfies readonly { readonly value: VisitorAccess; readonly label: string }[];

export const GATE_OPTIONS = [
  { value: "open", label: "열림" },
  { value: "paused", label: "멈춤" },
] as const satisfies readonly { readonly value: SignupGate; readonly label: string }[];

export type StatusTopicId = "fresh" | "conn" | "acc" | "hub" | "read" | "ai" | "story" | "mail";

type StatusTopic = Topic<StatusTopicId>;

const labelOf = <T extends string>(options: readonly { readonly value: T; readonly label: string }[], value: T | undefined): string =>
  options.find((option) => option.value === value)?.label ?? UNKNOWN_LABEL;

function useOfLimit(id: LimitId, settings: OpsServiceSettings | null, status: OpsStatus | null) {
  const { enforced, use, hot } = limitView(id, settings, status);
  const used = use === null || use === undefined ? UNKNOWN_LABEL : limitUseText(id, use);
  const limit = enforced === null ? UNKNOWN_LABEL : limitValueText(id, enforced);
  const text = used === UNKNOWN_LABEL && limit === UNKNOWN_LABEL ? UNKNOWN_LABEL : `${used} / ${limit}`;
  return { text, hot };
}

function freshTopic(status: OpsStatus | null): StatusTopic {
  const title = "자료 시각";
  if (status === null) return { id: "fresh", title, state: UNKNOWN_LABEL, attention: null, detail: UNKNOWN_LABEL, aside: "" };
  const rows = freshnessRows(status);
  const late = rows.filter((row) => row.late);
  const unknown = rows.filter((row) => row.ratio === null).length;
  const phase = status.upstream.state === "known" ? sourcePhaseMeta(status.upstream.value.phase) : null;
  const upstreamAge = rows.find((row) => row.id === "upstream")?.ageText ?? UNKNOWN_LABEL;
  return {
    id: "fresh",
    title,
    state: "정상",
    attention: attentionText([phase !== null && phase.tone !== "ok" ? `시세 원천 ${phase.label}` : null, late.length > 0 ? `${late.length}개 늦음` : null]),
    detail: late.length > 0 ? late.map((row) => row.label).join(", ") : `자료 ${rows.length}개`,
    aside: unknown > 0 ? `${UNKNOWN_LABEL} ${unknown}` : `시세 원천 ${upstreamAge}`,
  };
}

function connectionTopic(status: OpsStatus | null, settings: OpsServiceSettings | null): StatusTopic {
  const conn = useOfLimit("conn", settings, status);
  const vis = useOfLimit("vis", settings, status);
  const rejected = status?.connections.state === "known" ? status.connections.value.rejected : null;
  return {
    id: "conn",
    title: "접속과 거절",
    state: conn.text,
    attention: attentionText([conn.hot ? `실시간 ${conn.text}` : null, vis.hot ? `방문자 ${vis.text}` : null]),
    detail: `방문자 ${vis.text}`,
    aside: rejected === null ? `거절 ${UNKNOWN_LABEL}` : `거절 ${formatCount(rejected)}건`,
  };
}

function accountTopic(status: OpsStatus | null, settings: OpsServiceSettings | null): StatusTopic {
  const acc = useOfLimit("acc", settings, status);
  return {
    id: "acc",
    title: "공개와 가입",
    state: `계정 ${acc.text}`,
    attention: acc.hot ? `계정 ${acc.text}` : null,
    detail: `방문자 ${labelOf(ACCESS_OPTIONS, settings?.visitorAccess)}`,
    aside: `가입 ${labelOf(GATE_OPTIONS, settings?.signup.gate)}`,
  };
}

function hubTopic(status: OpsStatus | null): StatusTopic {
  const title = "실시간 허브";
  const hub = status?.hub.state === "known" ? status.hub.value : null;
  if (hub === null) return { id: "hub", title, state: UNKNOWN_LABEL, attention: null, detail: UNKNOWN_LABEL, aside: "" };
  const { framesDropped, tap } = hub;
  return {
    id: "hub",
    title,
    state: "정상",
    attention: attentionText([
      tap.interruptedStreams > 0 ? `스트림 ${formatCount(tap.interruptedStreams)}개 끊김` : null,
      framesDropped > 0 ? `건너뛴 프레임 ${formatCount(framesDropped)}` : null,
      tap.planLoaded ? null : "수신 계획 미적재",
    ]),
    detail: `수신 종목 ${formatCount(tap.collectedSymbols)}`,
    aside: `건너뛴 프레임 ${formatCount(framesDropped)}`,
  };
}

function readTopic(status: OpsStatus | null): StatusTopic {
  const title = "읽기";
  if (status === null) return { id: "read", title, state: UNKNOWN_LABEL, attention: null, detail: UNKNOWN_LABEL, aside: "" };
  const { rejections, backtest, queryLanes } = status.reads;
  const rejected = rejections.reduce((sum, entry) => sum + entry.count, 0);
  return {
    id: "read",
    title,
    state: `거절 ${formatCount(rejected)}건`,
    attention: null,
    detail: `백테스트 ${formatCell(backtest, (value) => `실행 ${formatCount(value.running)}, 대기 ${formatCount(value.waiting)}`)}`,
    aside: `조회 차선 ${formatCell(queryLanes, (value) => `열림 ${formatCount(value.open)}`)}`,
  };
}

function assistTopic(status: OpsStatus | null, settings: OpsServiceSettings | null): StatusTopic {
  const cost = useOfLimit("cost", settings, status);
  const enabled = settings?.assist.enabled ?? status?.assist.enabled;
  return {
    id: "ai",
    title: "AI 보조",
    state: cost.text,
    attention: cost.hot ? `AI 비용 ${cost.text}` : null,
    detail: enabled === undefined ? UNKNOWN_LABEL : enabled ? "켜짐" : "꺼짐",
    aside: `오늘 호출 ${status === null ? UNKNOWN_LABEL : formatCell(status.assist.today, (value) => formatCount(value.calls))}`,
  };
}

function storyTopic(status: OpsStatus | null): StatusTopic {
  const spent = (pick: (rows: readonly OpsStoryUse[]) => readonly OpsStoryUse[]) => (status === null ? UNKNOWN_LABEL : formatCell(status.storyUse, (rows) => storyUsd(storySpending(pick(rows)).costMicros)));
  return {
    id: "story",
    title: "종목 이야기",
    state: `오늘 ${spent((rows) => storyRowsToday(rows, status?.generatedAt ?? 0))}`,
    attention: null,
    detail: `최근 30일 ${spent((rows) => rows)}`,
    aside: "",
  };
}

function mailTopic(settings: OpsServiceSettings | null): StatusTopic {
  return {
    id: "mail",
    title: "로그인 메일",
    state: settings === null ? UNKNOWN_LABEL : `하루 ${formatCount(settings.mail.dailyLimit)}통까지`,
    attention: null,
    detail: "지난 24시간 기준",
    aside: "",
  };
}

export function statusTopics(status: OpsStatus | null, settings: OpsServiceSettings | null): readonly StatusTopic[] {
  return [
    freshTopic(status),
    connectionTopic(status, settings),
    accountTopic(status, settings),
    hubTopic(status),
    readTopic(status),
    assistTopic(status, settings),
    storyTopic(status),
    mailTopic(settings),
  ];
}
