import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { EmptyBoxIcon, WarningIcon } from "../../ui/icons";
import { Badge } from "../ui/Badge";
import { hasInternalAddress, readableFailure } from "../../api/readableFailure";

export type SkeletonShape = "line" | "card" | "chart" | "row";
export type EmptyKind = "waiting" | "none" | "failed";

const SLOW_LOAD_MS = 8000;

const SKELETON_ROWS: Record<SkeletonShape, number> = { line: 3, card: 3, chart: 1, row: 6 };

export function Skeleton({ label = "불러오는 중", rows, shape = "line", minHeight, retry }: { label?: string; rows?: number; shape?: SkeletonShape; minHeight?: number | string; retry?(): void }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), SLOW_LOAD_MS);
    return () => clearTimeout(id);
  }, []);
  const style: CSSProperties | undefined = minHeight === undefined ? undefined : { minHeight };
  return (
    <div role="status" aria-label={label} data-shape={shape} style={style} className="ui-state ui-skeleton">
      {Array.from({ length: rows ?? SKELETON_ROWS[shape] }, (_, index) => <span key={index} />)}
      <span className="sr-only">{label}</span>
      {slow && <div className="ui-skeleton-late">
        <span>아직 받는 중 · 서버 응답이 늦습니다</span>
        {retry && <button type="button" className="btn btn-sm" onClick={retry}>다시 시도</button>}
      </div>}
    </div>
  );
}

function kindIcon(kind: EmptyKind): ReactNode {
  if (kind === "waiting") return null;
  return kind === "failed" ? <WarningIcon size={20} /> : <EmptyBoxIcon size={20} />;
}

export function EmptyState({ title, children, action, onAction, icon, kind = "none" }: { title: string; children?: ReactNode; action?: string; onAction?: () => void; icon?: ReactNode; kind?: EmptyKind }) {
  const shownIcon = icon ?? kindIcon(kind);
  return (
    <div className="ui-state" data-kind={kind} data-tone={kind === "failed" ? "warning" : undefined}>
      {shownIcon && <span className="ui-state-icon">{shownIcon}</span>}
      <p className="ui-state-title">{kind === "failed" ? readableFailure(title) : title}</p>
      {children && <div className="ui-state-body">{children}</div>}
      {kind === "waiting" && <Badge tone="warning">대기 중</Badge>}
      {action && onAction && <button type="button" className="btn" onClick={onAction}>{action}</button>}
    </div>
  );
}

export function ErrorState({ message, retry, detail, icon, children }: { message: string; retry(): void; detail?: string; icon?: ReactNode; children?: ReactNode }) {
  return (
    <div role="alert" className="ui-state" data-tone="warning">
      <span className="ui-state-icon">{icon ?? <WarningIcon size={20} />}</span>
      <p className="ui-state-title">{readableFailure(message)}</p>
      {children && <div className="ui-state-body">{children}</div>}
      <button type="button" className="btn" onClick={retry}>다시 시도</button>
      {detail && !hasInternalAddress(detail) && <details className="ui-state-detail"><summary>자세히</summary><pre>{detail}</pre></details>}
    </div>
  );
}
