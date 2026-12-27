import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import { formatCommunityTime, formatFullDateTime } from "../../api/community";
import { formatPrice } from "../../lib/format";
import { periodBarLabel } from "../../lib/symbol";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { removeEtfRing } from "../../stores/etfAlerts";
import { removeIndicatorRing } from "../../stores/indicatorAlerts";
import { movePriceAlert, removePriceAlert, type AlertSide, type RungAlert } from "../../stores/priceAlerts";
import { BellIcon, ChatIcon, CloseIcon, MailIcon, MegaphoneIcon, StarIcon } from "../../ui/icons";
import { EmptyState, ErrorState, Skeleton } from "../overlay/State";
import { useSendSymbol } from "../pages/sendSymbol";
import { fundsText, RING_SUMMARY, ringDay } from "../price-alerts/etfAlertText";
import { useCurrentPrice } from "../price-alerts/currentPrice";
import { useReadAlerts } from "./readAlerts";
import { broadcastKey, type ReceivedAlert } from "./receivedAlerts";

const CROSSED_TEXT: Readonly<Record<AlertSide, string>> = { up: "원을 넘었습니다", down: "원 아래로 내려갔습니다" };

interface Face {
  readonly Icon: typeof BellIcon;
  readonly lead: string;
  readonly detail: string;
  readonly body?: string;
  readonly important?: boolean;
}

function faceOf(entry: ReceivedAlert): Face {
  switch (entry.kind) {
    case "price":
      return { Icon: BellIcon, lead: entry.alert.name, detail: `${formatPrice(entry.alert.price, false)}${CROSSED_TEXT[entry.alert.side]}` };
    case "etf":
      return { Icon: BellIcon, lead: entry.ring.name, detail: `${ringDay(entry.ring.day)}, ${fundsText(entry.ring)} ${RING_SUMMARY[entry.ring.kind]}` };
    case "indicator":
      return { Icon: BellIcon, lead: entry.ring.name, detail: `${entry.ring.label}, ${periodBarLabel(entry.ring.period)}` };
    case "replies":
      return { Icon: ChatIcon, lead: `댓글 ${entry.items.length}개`, detail: entry.items[0].title, body: entry.items[0].body };
    case "notification":
      return { Icon: entry.item.kind === "request_reply" ? MailIcon : entry.item.kind === "editor_pick" ? StarIcon : ChatIcon, lead: entry.item.title, detail: entry.item.body };
    case "broadcast":
      return { Icon: MegaphoneIcon, lead: entry.item.title, detail: entry.item.body, important: entry.item.severity === "important" };
  }
}

function pathOf(entry: ReceivedAlert): string | null {
  if (entry.kind === "replies") return `/board/${encodeURIComponent(entry.postId)}`;
  if (entry.kind !== "notification" || !entry.item.refId) return null;
  const page = entry.item.kind === "request_reply" ? "requests" : "board";
  return `/${page}/${encodeURIComponent(entry.item.refId)}`;
}

function RearmButton({ alert }: { readonly alert: RungAlert }) {
  const last = useCurrentPrice(alert.code);
  return (
    <button type="button" className="btn btn-sm" disabled={last === null || last === alert.price} onClick={() => { if (last !== null) movePriceAlert(alert.id, alert.price, last); }}>
      다시 걸기
    </button>
  );
}

function RowActions({ entry }: { readonly entry: ReceivedAlert }) {
  if (entry.kind === "price") {
    return (
      <div className="al-row-actions">
        <RearmButton alert={entry.alert} />
        <button type="button" className="icon-btn al-remove" aria-label={`${entry.alert.name} ${formatPrice(entry.alert.price, false)}원 알림 지우기`} onClick={() => removePriceAlert(entry.alert.id)}>
          <CloseIcon size={12} />
        </button>
      </div>
    );
  }
  if (entry.kind === "etf") {
    return (
      <div className="al-row-actions">
        <button type="button" className="icon-btn al-remove" aria-label={`${entry.ring.name} ${RING_SUMMARY[entry.ring.kind]} 알림 지우기`} onClick={() => removeEtfRing(entry.ring.id)}>
          <CloseIcon size={12} />
        </button>
      </div>
    );
  }
  if (entry.kind === "indicator") {
    return (
      <div className="al-row-actions">
        <button type="button" className="icon-btn al-remove" aria-label={`${entry.ring.name} ${entry.ring.label} 알림 지우기`} onClick={() => removeIndicatorRing(entry.ring.id)}>
          <CloseIcon size={12} />
        </button>
      </div>
    );
  }
  return null;
}

function ReceivedRow({ entry }: { readonly entry: ReceivedAlert }) {
  const navigate = useNavigate();
  const send = useSendSymbol();
  const { readOne } = useReadAlerts();
  const close = useAlertCenterStore((s) => s.close);
  const setExpanded = useAlertCenterStore((s) => s.setExpanded);
  const expanded = useAlertCenterStore((s) => entry.kind === "broadcast" && s.expandedId === entry.item.id);
  const { Icon, lead, detail, body, important } = faceOf(entry);
  const noticePostId = entry.kind === "broadcast" ? (entry.item.noticePostId ?? null) : null;

  const goTo = (path: string) => {
    close();
    void navigate(path);
  };
  const open = () => {
    readOne(entry);
    if (entry.kind === "broadcast") {
      setExpanded(expanded ? null : entry.item.id);
      return;
    }
    if (entry.kind === "price" || entry.kind === "etf") {
      const { code, name } = entry.kind === "price" ? entry.alert : entry.ring;
      close();
      send({ code, name });
      return;
    }
    if (entry.kind === "indicator") {
      close();
      send({ code: entry.ring.symbol, name: entry.ring.name });
      return;
    }
    const path = pathOf(entry);
    if (path !== null) goTo(path);
  };

  return (
    <li className="al-row" data-alert-key={entry.key} data-unseen={entry.unseen ? "" : undefined} data-actions={entry.kind === "price" ? "" : undefined} data-expanded={expanded ? "" : undefined}>
      <button type="button" className="al-row-main" data-opens-chart={entry.kind === "broadcast" ? undefined : ""} aria-expanded={entry.kind === "broadcast" ? expanded : undefined} onClick={open}>
        <span className="al-row-icon">
          <Icon size={16} />
        </span>
        <span className="al-row-text">
          <span className="al-row-lead">
            {entry.unseen && <span className="sr-only">읽지 않음 </span>}
            {important && <span className="al-important">중요 </span>}
            {lead}
          </span>
          {detail && <span className="al-row-detail">{detail}</span>}
          {body && <span className="al-row-body">{body}</span>}
        </span>
        <time className="al-row-time num" dateTime={new Date(entry.atMs).toISOString()} title={formatFullDateTime(entry.atMs)}>
          {formatCommunityTime(entry.atMs)}
        </time>
      </button>
      <RowActions entry={entry} />
      {expanded && noticePostId !== null && (
        <button type="button" className="btn-ghost btn-sm al-notice-link" onClick={() => goTo(`/board/${encodeURIComponent(noticePostId)}`)}>
          공지 글 보기
        </button>
      )}
    </li>
  );
}

interface ReceivedListProps {
  readonly items: readonly ReceivedAlert[];
  readonly inboxPending: boolean;
  readonly inboxFailed: boolean;
  retryInbox(): void;
}

export function ReceivedList({ items, inboxPending, inboxFailed, retryInbox }: ReceivedListProps) {
  const list = useRef<HTMLDivElement>(null);
  const expandedId = useAlertCenterStore((s) => s.expandedId);
  const shown = expandedId !== null && items.some((item) => item.key === broadcastKey(expandedId));
  useEffect(() => {
    if (expandedId === null || !shown) return;
    list.current?.querySelector(`[data-alert-key="${CSS.escape(broadcastKey(expandedId))}"]`)?.scrollIntoView({ block: "nearest" });
  }, [expandedId, shown]);

  return (
    <div ref={list}>
      {inboxFailed && <ErrorState message="받은 알림을 불러오지 못했습니다" retry={retryInbox} />}
      {items.length > 0 && <ul className="al-list">{items.map((entry) => <ReceivedRow key={entry.key} entry={entry} />)}</ul>}
      {inboxPending && <Skeleton label="받은 알림을 불러오는 중" shape="row" rows={3} />}
      {!inboxPending && !inboxFailed && items.length === 0 && <EmptyState title="받은 알림이 없습니다" />}
    </div>
  );
}
