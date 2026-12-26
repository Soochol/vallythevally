import type { OpsAssistCalls } from "../../api/generated/contract/OpsAssistCalls";
import type { OpsFeedLimits } from "../../api/generated/contract/OpsFeedLimits";
import type { OpsMailLimit } from "../../api/generated/contract/OpsMailLimit";
import type { OpsUsageCeilings } from "../../api/generated/contract/OpsUsageCeilings";
import { formatCount } from "./statusModel";

export const FEED_LIMIT_LABELS: Readonly<Record<keyof OpsFeedLimits, string>> = {
  visitorSymbols: "방문자 종목 한도",
  visitorConnectionsPerAddress: "같은 주소의 방문자 연결",
  connectionsPerAccount: "계정당 실시간 연결",
};

export const ASSIST_CALL_LABELS: Readonly<Record<keyof OpsAssistCalls, string>> = {
  dayCalls: "계정별 AI 하루 횟수",
  monthCalls: "계정별 AI 한 달 횟수",
};

export const MAIL_LIMIT_LABELS: Readonly<Record<keyof OpsMailLimit, string>> = {
  dailyLimit: "로그인 메일 하루 발송 수",
};

export type Parsed<T> = { readonly kind: "ok"; readonly value: T } | { readonly kind: "invalid"; readonly message: string };

type Read<K extends string> = (key: K) => string;

function parseCount(text: string, max: number, label: string): Parsed<number> {
  const value = Number(text);
  if (/^\d+$/.test(text) && value >= 1 && value <= max) return { kind: "ok", value };
  return { kind: "invalid", message: `${label}: 1부터 ${formatCount(max)}까지의 정수를 입력하세요` };
}

export function parseFeedLimits(read: Read<keyof OpsFeedLimits>, ceilings: OpsUsageCeilings): Parsed<OpsFeedLimits> {
  const parse = (key: keyof OpsFeedLimits) => parseCount(read(key), ceilings[key], FEED_LIMIT_LABELS[key]);
  const visitorSymbols = parse("visitorSymbols");
  if (visitorSymbols.kind === "invalid") return visitorSymbols;
  const visitorConnectionsPerAddress = parse("visitorConnectionsPerAddress");
  if (visitorConnectionsPerAddress.kind === "invalid") return visitorConnectionsPerAddress;
  const connectionsPerAccount = parse("connectionsPerAccount");
  if (connectionsPerAccount.kind === "invalid") return connectionsPerAccount;
  return {
    kind: "ok",
    value: {
      visitorSymbols: visitorSymbols.value,
      visitorConnectionsPerAddress: visitorConnectionsPerAddress.value,
      connectionsPerAccount: connectionsPerAccount.value,
    },
  };
}

export function parseAssistCalls(read: Read<keyof OpsAssistCalls>, ceilings: OpsUsageCeilings): Parsed<OpsAssistCalls> {
  const dayCalls = parseCount(read("dayCalls"), ceilings.assistDayCalls, ASSIST_CALL_LABELS.dayCalls);
  if (dayCalls.kind === "invalid") return dayCalls;
  const monthCalls = parseCount(read("monthCalls"), ceilings.assistMonthCalls, ASSIST_CALL_LABELS.monthCalls);
  if (monthCalls.kind === "invalid") return monthCalls;
  if (dayCalls.value > monthCalls.value) return { kind: "invalid", message: "하루 횟수는 한 달 횟수보다 클 수 없습니다" };
  return { kind: "ok", value: { dayCalls: dayCalls.value, monthCalls: monthCalls.value } };
}

export function parseMailLimit(read: Read<keyof OpsMailLimit>, ceilings: OpsUsageCeilings): Parsed<OpsMailLimit> {
  const dailyLimit = parseCount(read("dailyLimit"), ceilings.mailDaily, MAIL_LIMIT_LABELS.dailyLimit);
  return dailyLimit.kind === "invalid" ? dailyLimit : { kind: "ok", value: { dailyLimit: dailyLimit.value } };
}
