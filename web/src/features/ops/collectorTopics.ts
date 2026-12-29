import type { CollectorCoverage } from "../../api/generated/CollectorCoverage";
import type { CollectorDisk } from "../../api/generated/CollectorDisk";
import type { CollectorStatus } from "../../api/generated/CollectorStatus";
import type { CollectorStatusPage } from "../../api/generated/CollectorStatusPage";
import type { CollectorUniverseChanges } from "../../api/generated/CollectorUniverseChanges";
import { bannerOf, bytesText, coverageRatio, dateText, dayStateOf, keyStateOf, verdictOf } from "../collector-board/labels";
import { formatCount, UNKNOWN_LABEL } from "./statusModel";
import { HOT_RATIO } from "./limits";
import type { Topic } from "./topics";

export type CollectorTopicId = "now" | "lag" | "days" | "univ" | "obs" | "disk";

type CollectorTopic = Topic<CollectorTopicId>;

const unknownTopic = (id: CollectorTopicId, title: string, state = UNKNOWN_LABEL): CollectorTopic => ({ id, title, state, attention: null, detail: "", aside: "" });

export const universeGroups = (changes: CollectorUniverseChanges) =>
  [
    ["신규", changes.added.length],
    ["폐지", changes.removed.length],
    ["이름 변경", changes.renamed.length],
    ["거래정지 시작", changes.halt_started.length],
    ["거래정지 해제", changes.halt_lifted.length],
  ] as const;

function receivingReason(page: CollectorStatusPage, status: CollectorStatus | null): string | null {
  const banner = bannerOf(page.judgment);
  if (banner.alert) return banner.title;
  if (status === null) return null;
  const { today, keys, alerts } = status;
  if (today.disconnected_stocks > 0) return `${formatCount(today.disconnected_stocks)}종목 끊김`;
  if (today.register_failed_batches > 0) return `등록 실패 ${formatCount(today.register_failed_batches)}묶음`;
  const badKey = keys.find((key) => keyStateOf(key.state).tone === "bad");
  if (badKey !== undefined) return `${badKey.name} ${keyStateOf(badKey.state).label}`;
  const warnings = alerts.filter((alert) => alert.kind !== "plan_note").length;
  return warnings > 0 ? `경보 ${formatCount(alerts.length)}` : null;
}

function receivingTopic(page: CollectorStatusPage | null): CollectorTopic {
  const title = "받는 중";
  if (page === null) return unknownTopic("now", title);
  const { status } = page;
  const attention = receivingReason(page, status);
  if (status === null) return { ...unknownTopic("now", title, "받은 상태 없음"), attention };
  const alertCount = status.alerts.length;
  return {
    id: "now",
    title,
    state: "정상",
    attention,
    detail: `${formatCount(status.today.receiving_stocks)} / ${formatCount(status.today.planned_stocks)}종목`,
    aside: alertCount > 0 ? `경보 ${formatCount(alertCount)}` : "경보 없음",
  };
}

export const LATE_CONNECTION_SECS = 10;
const LAG_CURRENT_SECS = 180;

function lagTopic(page: CollectorStatusPage | null): CollectorTopic {
  const title = "시세 지연";
  const receivedAt = page?.received_at ?? null;
  const status = page?.status ?? null;
  if (receivedAt === null || status === null) return unknownTopic("lag", title);
  const current = status.keys.flatMap(({ name, quote_lag: [latest] = [] }) => (latest !== undefined && (latest.minute + 1) * 60 + LAG_CURRENT_SECS >= receivedAt ? [{ name, secs: latest.median_secs }] : []));
  const worst = current.toSorted((a, b) => b.secs - a.secs)[0];
  if (worst === undefined) return unknownTopic("lag", title, "지금 받는 호가 없음");
  return {
    id: "lag",
    title,
    state: "정상",
    attention: worst.secs >= LATE_CONNECTION_SECS ? `${worst.name} ${formatCount(worst.secs)}초 늦음` : null,
    detail: `가장 밀린 연결 ${formatCount(worst.secs)}초`,
    aside: "",
  };
}

function daysTopic(coverage: CollectorCoverage | null): CollectorTopic {
  const title = "날짜별 자료";
  if (coverage === null) return unknownTopic("days", title);
  const days = coverage.days.toSorted((a, b) => b.date - a.date);
  const latest = days[0];
  if (latest === undefined) return unknownTopic("days", title, "정리된 날짜 없음");
  const bad = days.find((day) => dayStateOf(day.state).tone === "bad");
  return {
    id: "days",
    title,
    state: latest.verified === null ? dayStateOf(latest.state).label : latest.verified ? "원문 대조 통과" : "원문 대조 실패",
    attention: bad === undefined ? null : `${dateText(bad.date)} ${dayStateOf(bad.state).label}`,
    detail: dateText(latest.date),
    aside: coverageRatio(latest),
  };
}

function universeTopic(status: CollectorStatus | null): CollectorTopic {
  const title = "종목 목록 변동";
  if (status === null) return unknownTopic("univ", title);
  const notes = status.alerts.filter((alert) => alert.kind === "plan_note").length;
  const attention = notes > 0 ? `계획 안내 ${formatCount(notes)}건` : null;
  const changes = status.universe_changes;
  if (changes === null) return { ...unknownTopic("univ", title, "아직 받지 않음"), attention };
  const groups = universeGroups(changes).filter(([, count]) => count > 0);
  return {
    id: "univ",
    title,
    state: `${formatCount(groups.reduce((sum, [, count]) => sum + count, 0))}종목`,
    attention,
    detail: groups.map(([label, count]) => `${label} ${formatCount(count)}`).join(", ") || "변동 없음",
    aside: "전날 대비",
  };
}

function observationTopic(status: CollectorStatus | null): CollectorTopic {
  const title = "관측일 판단";
  if (status === null) return unknownTopic("obs", title);
  const day = status.observation_day;
  const verdict = day === null ? null : verdictOf(day.verdict);
  return {
    id: "obs",
    title,
    state: verdict?.label ?? "판단 전",
    attention: day?.verdict === "unknown" ? `관측일 ${UNKNOWN_LABEL}` : null,
    detail: dateText(status.date),
    aside: "",
  };
}

export function diskUse(disk: CollectorDisk) {
  const { filesystem } = disk.disk;
  if (filesystem === null) return null;
  const used = filesystem.total_bytes - filesystem.free_bytes;
  const ratio = filesystem.total_bytes === 0 ? 1 : used / filesystem.total_bytes;
  return { used, total: filesystem.total_bytes, free: filesystem.free_bytes, ratio, hot: ratio >= HOT_RATIO };
}

function diskTopic(disk: CollectorDisk | null): CollectorTopic {
  const title = "디스크";
  const use = disk === null ? null : diskUse(disk);
  if (use === null) return unknownTopic("disk", title);
  return {
    id: "disk",
    title,
    state: `여유 ${bytesText(use.free)}`,
    attention: use.hot ? `여유 ${bytesText(use.free)}` : null,
    detail: `${bytesText(use.used)} / ${bytesText(use.total)}`,
    aside: "",
  };
}

export function collectorTopics(page: CollectorStatusPage | null, coverage: CollectorCoverage | null, disk: CollectorDisk | null): readonly CollectorTopic[] {
  const status = page?.status ?? null;
  return [receivingTopic(page), lagTopic(page), daysTopic(coverage), universeTopic(status), observationTopic(status), diskTopic(disk)];
}
