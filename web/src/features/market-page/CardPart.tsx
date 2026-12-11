import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { ApiErrorCode } from "../../api/generated/ApiErrorCode";
import type { Broker } from "../../api/generated/contract/Broker";
import type { KstDate } from "../../api/generated/KstDate";
import type { MarketOverviewPart } from "../../api/generated/MarketOverviewPart";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { ApiRequestError } from "../../api/http";
import { useMarketSource } from "../../stores/kiwoomLink";
import { EmptyState, Skeleton, type SkeletonShape } from "../overlay/State";
import { FEED_UNAVAILABLE_TEXT, feedMarkOf } from "../status/marketFeed";
import { neutralBrokerName } from "../system-settings/brokers";
import { openSystemSettings } from "../system-settings/open";
import { Badge } from "../ui/Badge";
import { formatSnapshotDayLabel, scopeLabel } from "./derivedFormat";
import { marketBasisOf } from "./marketSections";

const NOT_PREPARED_HINT = "수집기가 장중(평일 08:00–20:00)에 자료를 채우면 1분마다 자동으로 갱신됩니다";

export function FeedMark({ received }: { received: Broker | undefined }) {
  const source = useMarketSource();
  const mark = received === undefined ? null : feedMarkOf(source, received);
  return mark === null ? null : <span className="mk-feed-mark" data-testid="feed-source-mark" title={`이 칸은 ${neutralBrokerName(mark)}에서 받았습니다`}>{neutralBrokerName(mark)}</span>;
}

export function FeedUnavailable() {
  return (
    <div className="mk-unavailable" data-testid="feed-unavailable">
      <p className="mk-empty">{FEED_UNAVAILABLE_TEXT}</p>
      <button type="button" className="btn btn-sm" onClick={() => openSystemSettings("kiwoom")}>시스템 설정 이어가기</button>
    </div>
  );
}

export function ScopeBasisBadge({ scope }: { scope: MarketOverviewScope }) {
  return <Badge>{scopeLabel(scope)}</Badge>;
}

export function SnapshotBadge({ day }: { day: KstDate | undefined }) {
  if (day === undefined) return null;
  return (
    <span className="mk-basis-item" data-testid="snapshot-fallback-badge" data-snapshot-day={day}>
      <Badge tone="warning">{formatSnapshotDayLabel(day)}</Badge>
    </span>
  );
}

export function MarketBasisBadge({ scope }: { scope: MarketOverviewScope }) {
  const basis = marketBasisOf(scope);
  if (basis.fallback) {
    return (
      <span className="mk-basis-item" title={basis.tooltip}>
        <Badge tone="warning">{basis.label}</Badge>
      </span>
    );
  }
  return <Badge>{basis.label}</Badge>;
}

export function CardShell({
  title,
  basis,
  controls,
  hint,
  source,
  card,
  children,
}: {
  title: string;
  basis?: ReactNode;
  controls?: ReactNode;
  hint?: ReactNode;
  source?: Broker;
  card: string;
  children: ReactNode;
}) {
  return (
    <section className="mk-card" aria-label={title} data-card={card}>
      <header className="mk-card-head">
        <h3>{title}</h3>
        <FeedMark received={source} />
        {basis !== undefined && <span className="mk-card-basis">{basis}</span>}
        {controls !== undefined && <span className="mk-card-controls">{controls}</span>}
      </header>
      <div className="mk-card-body">{children}</div>
      {hint !== undefined && <footer className="mk-card-hint">{hint}</footer>}
    </section>
  );
}

export function CardError({ message, retry, code }: { message: string; retry?: () => void; code?: ApiErrorCode | "network" }) {
  if (code === "not_prepared") {
    return (
      <div role="alert" className="mk-pending" data-kind="not-prepared">
        <div className="mk-pending-head">
          <span className="mk-pending-title">
            <i className="mk-pending-dot" aria-hidden="true" />
            <span>{message}</span>
          </span>
          {retry !== undefined && <button type="button" className="btn btn-sm" onClick={retry}>다시 확인</button>}
        </div>
        <p className="mk-pending-hint">{NOT_PREPARED_HINT}</p>
      </div>
    );
  }
  return (
    <div role="alert" className="mk-error">
      <span>{message}</span>
      {retry !== undefined && <button type="button" className="btn btn-sm" onClick={retry}>다시 시도</button>}
    </div>
  );
}

export interface SkeletonSpec {
  shape: SkeletonShape;
  minHeight: string;
  placeholder?: ReactNode;
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <div className="mk-empty-state"><EmptyState title={String(children)} /></div>;
}

export function Loaded<T>({ query, label, skeleton, children }: { query: UseQueryResult<T>; label: string; skeleton: SkeletonSpec; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.isError) {
    const code = query.error instanceof ApiRequestError ? query.error.code : undefined;
    const message = query.error instanceof Error ? query.error.message : `${label}을 받지 못했습니다`;
    return <CardError message={message} code={code} retry={() => void query.refetch()} />;
  }
  if (skeleton.placeholder !== undefined) return <div role="status" aria-label={`${label}을 받는 중`} className="mk-placeholder">{skeleton.placeholder}</div>;
  return <Skeleton label={`${label}을 받는 중`} shape={skeleton.shape} minHeight={skeleton.minHeight} />;
}

export function PartView<T>({ part, onRetry, children }: { part: MarketOverviewPart<T>; onRetry?: () => void; children: (value: T) => ReactNode }) {
  return part.status === "ok" ? <>{children(part.value)}</> : <CardError message={part.error.message} code={part.error.code} retry={onRetry} />;
}
