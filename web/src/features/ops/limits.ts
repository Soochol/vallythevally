import type { OpsServiceSettings } from "../../api/generated/contract/OpsServiceSettings";
import type { OpsStatus } from "../../api/generated/contract/OpsStatus";
import type { OpsUsageCeilings } from "../../api/generated/contract/OpsUsageCeilings";
import type { OpsServiceChange } from "../../api/ops";
import { budgetInputText, formatBudgetMicros, formatCount, formatUsdMicros, parseBudgetMicros } from "./statusModel";

export type LimitId = "conn" | "vis" | "sym" | "addr" | "per" | "acc" | "cost" | "day" | "mon" | "mail";

export const HOT_RATIO = 0.8;

const MAX_ACCOUNTS_CEILING = 4_294_967_295;

interface Sources {
  readonly settings: OpsServiceSettings | null;
  readonly status: OpsStatus | null;
}

interface LimitSpec {
  readonly name: string;
  readonly format: "count" | "dollar";
  readonly saved: (sources: Sources) => number | null;
  readonly enforced?: (status: OpsStatus | null) => number | null;
  readonly use?: (status: OpsStatus | null) => number | null;
}

const hubUse = (status: OpsStatus | null, key: "connections" | "visitors") => {
  const cell = status?.[key];
  return cell?.state === "known" ? cell.value : null;
};

const LIMITS: Readonly<Record<LimitId, LimitSpec>> = {
  conn: {
    name: "실시간 연결",
    format: "count",
    saved: ({ settings, status }) => settings?.realtimeLimits?.maxConnections ?? hubUse(status, "connections")?.limit ?? null,
    enforced: (status) => hubUse(status, "connections")?.limit ?? null,
    use: (status) => hubUse(status, "connections")?.connections ?? null,
  },
  vis: {
    name: "방문자 연결",
    format: "count",
    saved: ({ settings, status }) => settings?.realtimeLimits?.maxVisitorConnections ?? hubUse(status, "visitors")?.limit ?? null,
    enforced: (status) => hubUse(status, "visitors")?.limit ?? null,
    use: (status) => hubUse(status, "visitors")?.connections ?? null,
  },
  sym: { name: "방문자 종목", format: "count", saved: ({ settings }) => settings?.feedLimits?.visitorSymbols ?? null },
  addr: { name: "같은 주소의 방문자 연결", format: "count", saved: ({ settings }) => settings?.feedLimits?.visitorConnectionsPerAddress ?? null },
  per: { name: "계정당 실시간 연결", format: "count", saved: ({ settings }) => settings?.feedLimits?.connectionsPerAccount ?? null },
  acc: {
    name: "계정",
    format: "count",
    saved: ({ settings, status }) => settings?.signup.maxAccounts ?? status?.accounts.limit ?? null,
    use: (status) => (status?.accounts.count.state === "known" ? status.accounts.count.value : null),
  },
  cost: {
    name: "오늘 AI 비용",
    format: "dollar",
    saved: ({ settings, status }) => settings?.assist.dailyBudgetMicros ?? (status?.assist.dailyBudgetMicros.state === "known" ? status.assist.dailyBudgetMicros.value : null),
    use: (status) => (status?.assist.today.state === "known" ? status.assist.today.value.costMicros + status.assist.today.value.heldMicros : null),
  },
  day: { name: "계정별 AI 하루 횟수", format: "count", saved: ({ settings }) => settings?.assistCalls.dayCalls ?? null },
  mon: { name: "계정별 AI 한 달 횟수", format: "count", saved: ({ settings }) => settings?.assistCalls.monthCalls ?? null },
  mail: { name: "로그인 메일 하루 발송 수", format: "count", saved: ({ settings }) => settings?.mail.dailyLimit ?? null },
};

export const limitName = (id: LimitId): string => LIMITS[id].name;
export const limitFormat = (id: LimitId): "count" | "dollar" => LIMITS[id].format;

export interface LimitView {
  readonly value: number | null;
  readonly enforced: number | null;
  readonly use: number | null | undefined;
  readonly ratio: number | null;
  readonly hot: boolean;
}

export function limitView(id: LimitId, settings: OpsServiceSettings | null, status: OpsStatus | null): LimitView {
  const spec = LIMITS[id];
  const value = spec.saved({ settings, status });
  const enforced = spec.enforced?.(status) ?? value;
  const use = spec.use === undefined ? undefined : spec.use(status);
  const ratio = enforced === null || use === null || use === undefined ? null : enforced === 0 ? 1 : use / enforced;
  return { value, enforced, use, ratio, hot: ratio !== null && ratio >= HOT_RATIO };
}

export const limitValueText = (id: LimitId, value: number): string => (LIMITS[id].format === "dollar" ? formatBudgetMicros(value) : formatCount(value));
export const limitUseText = (id: LimitId, use: number): string => (LIMITS[id].format === "dollar" ? formatUsdMicros(use) : formatCount(use));

const GROUPS: readonly (readonly LimitId[])[] = [["conn", "vis"], ["sym", "addr", "per"], ["day", "mon"]];

const sendGroup = (id: LimitId): readonly LimitId[] => GROUPS.find((group) => group.includes(id)) ?? [id];

export function editedLimits(id: LimitId, settings: OpsServiceSettings, status: OpsStatus | null): readonly LimitId[] {
  return sendGroup(id).filter((member) => member === id || limitView(member, settings, status).value === null);
}

export function limitInputText(id: LimitId, settings: OpsServiceSettings, status: OpsStatus | null): string {
  const { value } = limitView(id, settings, status);
  if (value === null) return "";
  return LIMITS[id].format === "dollar" ? budgetInputText(value) : String(value);
}

export function limitBlocked(id: LimitId, settings: OpsServiceSettings): string | null {
  if ((id === "day" || id === "mon") && !settings.assist.keyConfigured) return "AI 공급자 키가 없어 바꿀 수 없습니다";
  if (id === "mail" && !settings.mail.serverConfigured) return "메일 서버가 없어 바꿀 수 없습니다";
  return null;
}

export type LimitDrafts = Readonly<Partial<Record<LimitId, string>>>;

export type LimitChange =
  | { readonly kind: "ok"; readonly value: OpsServiceChange }
  | { readonly kind: "invalid"; readonly message: string };

type Count = Exclude<LimitId, "cost">;

function ceilingOf(id: Count, settings: OpsServiceSettings): number {
  const ceilings: Readonly<Record<Count, number | keyof OpsUsageCeilings>> = {
    conn: settings.realtimeConnectionsCeiling,
    vis: settings.realtimeConnectionsCeiling - 1,
    sym: "visitorSymbols",
    addr: "visitorConnectionsPerAddress",
    per: "connectionsPerAccount",
    acc: MAX_ACCOUNTS_CEILING,
    day: "assistDayCalls",
    mon: "assistMonthCalls",
    mail: "mailDaily",
  };
  const ceiling = ceilings[id];
  return typeof ceiling === "number" ? ceiling : settings.usageCeilings[ceiling];
}

type Invalid = { readonly kind: "invalid"; readonly message: string };
type ReadCount = { readonly kind: "ok"; readonly value: number } | Invalid;

const invalid = (message: string): Invalid => ({ kind: "invalid", message });
const change = (value: OpsServiceChange): LimitChange => ({ kind: "ok", value });

export function limitChange(id: LimitId, drafts: LimitDrafts, settings: OpsServiceSettings, status: OpsStatus | null): LimitChange {
  const read = (member: Count): ReadCount => {
    const text = drafts[member] ?? limitInputText(member, settings, status);
    const min = member === "acc" ? 0 : 1;
    const max = ceilingOf(member, settings);
    const value = Number(text);
    if (/^\d+$/.test(text) && value >= min && value <= max) return { kind: "ok", value };
    const named = member === id ? "" : `${LIMITS[member].name}: `;
    return invalid(`${named}${min}부터 ${formatCount(max)}까지 입력하세요`);
  };
  switch (id) {
    case "conn":
    case "vis": {
      const conn = read("conn");
      if (conn.kind === "invalid") return conn;
      const vis = read("vis");
      if (vis.kind === "invalid") return vis;
      if (vis.value >= conn.value) {
        return invalid(id === "conn" ? `방문자 연결 상한 ${formatCount(vis.value)}보다 커야 합니다` : `실시간 연결 상한 ${formatCount(conn.value)}보다 작아야 합니다`);
      }
      return change({ kind: "realtime_limits", limits: { maxConnections: conn.value, maxVisitorConnections: vis.value } });
    }
    case "sym":
    case "addr":
    case "per": {
      const sym = read("sym");
      if (sym.kind === "invalid") return sym;
      const addr = read("addr");
      if (addr.kind === "invalid") return addr;
      const per = read("per");
      if (per.kind === "invalid") return per;
      return change({ kind: "feed_limits", limits: { visitorSymbols: sym.value, visitorConnectionsPerAddress: addr.value, connectionsPerAccount: per.value } });
    }
    case "day":
    case "mon": {
      const day = read("day");
      if (day.kind === "invalid") return day;
      const mon = read("mon");
      if (mon.kind === "invalid") return mon;
      if (day.value > mon.value) return invalid(id === "day" ? "한 달 횟수보다 클 수 없습니다" : "하루 횟수보다 작을 수 없습니다");
      return change({ kind: "assist_calls", calls: { dayCalls: day.value, monthCalls: mon.value } });
    }
    case "acc": {
      const acc = read("acc");
      return acc.kind === "invalid" ? acc : change({ kind: "max_accounts", maxAccounts: acc.value });
    }
    case "mail": {
      const mail = read("mail");
      return mail.kind === "invalid" ? mail : change({ kind: "mail_limit", limit: { dailyLimit: mail.value } });
    }
    case "cost": {
      const ceiling = settings.assist.dailyBudgetCeilingMicros;
      const micros = parseBudgetMicros(drafts.cost ?? limitInputText("cost", settings, status), ceiling);
      if (micros === null) return invalid(`0보다 크고 ${budgetInputText(ceiling)}까지 입력하세요`);
      return change({ kind: "assist_budget", dailyBudgetMicros: micros });
    }
    default: {
      const _exhaustive: never = id;
      return _exhaustive;
    }
  }
}
