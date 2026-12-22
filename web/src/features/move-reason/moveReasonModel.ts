import type { MoveReasonDetail } from "../../api/generated/MoveReasonDetail";
import type { MoveReasonDirection } from "../../api/generated/MoveReasonDirection";
import type { MoveReasons } from "../../api/generated/MoveReasons";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatPercent } from "../../lib/format";
import { formatNewsTime } from "../news/newsModel";

type ThemeDetail = Extract<MoveReasonDetail, { kind: "theme" }>;

export interface MoveReasonRow {
  readonly key: string;
  readonly label: string;
  readonly message: string;
  readonly source: string;
  readonly peers: readonly { readonly name: string; readonly change: string; readonly up: boolean }[];
  readonly since: string;
}

export interface MoveReasonCard {
  readonly badge: string;
  readonly title: string;
  readonly rows: readonly MoveReasonRow[];
}

const MOVED: Record<MoveReasonDirection, string> = { up: "상승", down: "하락" };
const WHY: Record<MoveReasonDirection, string> = { up: "왜 올랐지?", down: "왜 내렸지?" };
const TITLE: Record<MoveReasonDirection, string> = { up: "오른 이유", down: "내린 이유" };
const THEME_LABEL: Record<ThemeDetail["source"], string> = { recommended: "추천 테마", kiwoom: "키움 테마" };

const KST_OFFSET_SECS = 9 * 3600;

function kstClock(at: UnixSeconds): string {
  const secs = (((at + KST_OFFSET_SECS) % 86_400) + 86_400) % 86_400;
  const hours = Math.floor(secs / 3600);
  const minutes = Math.floor((secs % 3600) / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function row(detail: MoveReasonDetail, direction: MoveReasonDirection, since: UnixSeconds, index: number): MoveReasonRow {
  const sinceText = `${kstClock(since)}부터`;
  if (detail.kind === "news") {
    return {
      key: `news-${index}`,
      label: "뉴스",
      message: detail.reason,
      source: [detail.press, formatNewsTime(detail.articleTime)].filter(Boolean).join(" ") + (detail.title ? ` · ${detail.title}` : ""),
      peers: [],
      since: sinceText,
    };
  }
  return {
    key: `theme-${detail.source}-${index}`,
    label: THEME_LABEL[detail.source],
    message: `${detail.themeName} ${detail.memberCount}종목 중 ${detail.sameDirectionCount}종목 ${MOVED[direction]}`,
    source: `테마 평균 ${formatPercent(detail.averageChangePct)}`,
    peers: detail.peers.map((peer) => ({ name: peer.name, change: formatPercent(peer.changePct), up: peer.changePct > 0 })),
    since: sinceText,
  };
}

export function moveReasonCard(reasons: MoveReasons): MoveReasonCard | null {
  const direction = reasons.direction;
  if (direction === null || reasons.items.length === 0) return null;
  const news = reasons.items.find((item) => item.detail.kind === "news");
  const theme = reasons.items.find((item): item is typeof item & { detail: ThemeDetail } => item.detail.kind === "theme");
  const badge = news ? WHY[direction] : theme ? `${theme.detail.themeName} 동반 ${MOVED[direction]}` : null;
  if (badge === null) return null;
  return {
    badge,
    title: TITLE[direction],
    rows: reasons.items.map((item, index) => row(item.detail, direction, item.since, index)),
  };
}
